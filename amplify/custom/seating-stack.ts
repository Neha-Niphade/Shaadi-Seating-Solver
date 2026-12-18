import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as sfn from "aws-cdk-lib/aws-stepfunctions";
import * as logs from "aws-cdk-lib/aws-logs";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import * as integrations from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as authorizers from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subscriptions from "aws-cdk-lib/aws-sns-subscriptions";
import * as iam from "aws-cdk-lib/aws-iam";
import * as path from "node:path";

interface SeatingStackProps {
  userPoolId: string;
  userPoolClientId: string;
  plannerAlertEmail?: string;
}

export class SeatingSolverStack extends Construct {
  public readonly apiUrl: string;

  constructor(scope: Construct, id: string, props: SeatingStackProps) {
    super(scope, id);
    const region = cdk.Stack.of(this).region;

    // 1. DynamoDB Table + ByOwner index
    const dataTable = new dynamodb.Table(this, "ShaadiDataTable", {
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "SK", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    dataTable.addGlobalSecondaryIndex({
      indexName: "ByOwner",
      partitionKey: { name: "GSI1PK", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "GSI1SK", type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // 2. S3 bucket for temporary solver JSON files (auto-deletes after 7 days)
    const artifactBucket = new s3.Bucket(this, "SolverArtifactBucket", {
      lifecycleRules: [{ prefix: "executions/", expiration: cdk.Duration.days(7) }],
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // 3. Lambda 1: Validate & Fevicol Group (Node.js)
    const validateFn = new nodejs.NodejsFunction(this, "ValidateAndGroupFn", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      entry: path.join(process.cwd(), "amplify/functions/validate-and-group/handler.ts"),
      timeout: cdk.Duration.seconds(10),
      memorySize: 512,
      tracing: lambda.Tracing.ACTIVE,
      environment: { ARTIFACT_BUCKET: artifactBucket.bucketName },
    });
    artifactBucket.grantPut(validateFn);

    // 4. Workers 1-8: Rust Lambda (must build bootstrap.zip BEFORE deploying!)
    const rustSolverFn = new lambda.Function(this, "RustSaSolverFn", {
      runtime: lambda.Runtime.PROVIDED_AL2023,
      architecture: lambda.Architecture.ARM_64,
      handler: "bootstrap",
      code: lambda.Code.fromAsset(
        path.join(process.cwd(), "lambdas/rust-sa-solver/target/lambda/bootstrap/bootstrap.zip")
      ),
      timeout: cdk.Duration.seconds(5),
      memorySize: 1024,
      tracing: lambda.Tracing.ACTIVE,
    });
    artifactBucket.grantRead(rustSolverFn);

    // 5. Worker 9: Python OR-Tools Docker Lambda (Docker Desktop must be running!)
    const cpsatSolverFn = new lambda.DockerImageFunction(this, "CpSatSolverFn", {
      code: lambda.DockerImageCode.fromImageAsset(
        path.join(process.cwd(), "lambdas/python-cpsat-solver")
      ),
      architecture: lambda.Architecture.ARM_64,
      timeout: cdk.Duration.seconds(6),
      memorySize: 2048,
      tracing: lambda.Tracing.ACTIVE,
    });
    artifactBucket.grantRead(cpsatSolverFn);

    // 6. EventBridge + SNS email alerts
    const alertTopic = new sns.Topic(this, "PlanGeneratedTopic");
    if (props.plannerAlertEmail) {
      alertTopic.addSubscription(new subscriptions.EmailSubscription(props.plannerAlertEmail));
    }
    new events.Rule(this, "PlanGeneratedRule", {
      eventPattern: { source: ["shaadi.solver"], detailType: ["SeatingPlanGenerated"] },
      targets: [new targets.SnsTopic(alertTopic)],
    });

    // 7. Lambda 3: Rank & Explain
    const rankFn = new nodejs.NodejsFunction(this, "RankAndExplainFn", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      entry: path.join(process.cwd(), "amplify/functions/rank-and-explain/handler.ts"),
      timeout: cdk.Duration.seconds(10),
      memorySize: 512,
      tracing: lambda.Tracing.ACTIVE,
      environment: { DATA_TABLE_NAME: dataTable.tableName, EVENT_BUS_NAME: "default", BEDROCK_REGION: region },
    });
    artifactBucket.grantRead(rankFn);
    dataTable.grantWriteData(rankFn);
    rankFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ["events:PutEvents"],
      resources: [`arn:aws:events:${region}:${cdk.Stack.of(this).account}:event-bus/default`],
    }));
    rankFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ["bedrock:InvokeModel"],
      resources: [`arn:aws:bedrock:${region}::foundation-model/amazon.nova-micro-v1:0`],
    }));

    // 8. Bonus Lambda: Bedrock Hinglish rule extractor
    const aiParseFn = new nodejs.NodejsFunction(this, "AiParseNotesFn", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      entry: path.join(process.cwd(), "amplify/functions/ai-parse-notes/handler.ts"),
      timeout: cdk.Duration.seconds(10),
      environment: { BEDROCK_REGION: region },
    });
    aiParseFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ["bedrock:InvokeModel"],
      resources: [`arn:aws:bedrock:${region}::foundation-model/amazon.nova-micro-v1:0`],
    }));

    // 9. Weddings CRUD Lambda
    const weddingsCrudFn = new nodejs.NodejsFunction(this, "WeddingsCrudFn", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      entry: path.join(process.cwd(), "amplify/functions/weddings-crud/handler.ts"),
      timeout: cdk.Duration.seconds(10),
      memorySize: 256,
      tracing: lambda.Tracing.ACTIVE,
      environment: { DATA_TABLE_NAME: dataTable.tableName },
    });
    dataTable.grantReadWriteData(weddingsCrudFn);

    // 10. Step Functions Express Workflow
    const sfnLogGroup = new logs.LogGroup(this, "SeatingSfnLogs", {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const stateMachine = new sfn.StateMachine(this, "SeatingSolverWorkflow", {
      stateMachineType: sfn.StateMachineType.EXPRESS,
      definitionBody: sfn.DefinitionBody.fromFile(
        path.join(process.cwd(), "amplify/stepfunctions/seating-workflow.asl.json")
      ),
      definitionSubstitutions: {
        ValidateFnArn: validateFn.functionArn,
        RustSolverFnArn: rustSolverFn.functionArn,
        CpSatSolverFnArn: cpsatSolverFn.functionArn,
        RankFnArn: rankFn.functionArn,
      },
      logs: { destination: sfnLogGroup, level: sfn.LogLevel.ALL },
      tracingEnabled: true,
    });
    validateFn.grantInvoke(stateMachine);
    rustSolverFn.grantInvoke(stateMachine);
    cpsatSolverFn.grantInvoke(stateMachine);
    rankFn.grantInvoke(stateMachine);

    // 11. API Entry Lambda (triggers Step Functions)
    const solveApiFn = new nodejs.NodejsFunction(this, "SolveApiEntryFn", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      entry: path.join(process.cwd(), "amplify/functions/solve-api/handler.ts"),
      timeout: cdk.Duration.seconds(20),
      environment: { STATE_MACHINE_ARN: stateMachine.stateMachineArn },
    });
    stateMachine.grantStartSyncExecution(solveApiFn);

    // 12. API Gateway HTTP API protected by Cognito JWT
    const httpApi = new apigwv2.HttpApi(this, "ShaadiHttpApi", {
      corsPreflight: {
        allowOrigins: ["*"],
        allowMethods: [
          apigwv2.CorsHttpMethod.GET,
          apigwv2.CorsHttpMethod.POST,
          apigwv2.CorsHttpMethod.PUT,
          apigwv2.CorsHttpMethod.DELETE,
          apigwv2.CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: ["Content-Type", "Authorization"],
      },
    });
    const jwtAuthorizer = new authorizers.HttpJwtAuthorizer(
      "CognitoJwtAuth",
      `https://cognito-idp.${region}.amazonaws.com/${props.userPoolId}`,
      { jwtAudience: [props.userPoolClientId] }
    );
    const crudInt = new integrations.HttpLambdaIntegration("WeddingsCrudInt", weddingsCrudFn);

    httpApi.addRoutes({ path: "/solve", methods: [apigwv2.HttpMethod.POST], integration: new integrations.HttpLambdaIntegration("SolveInt", solveApiFn), authorizer: jwtAuthorizer });
    httpApi.addRoutes({ path: "/ai/parse-notes", methods: [apigwv2.HttpMethod.POST], integration: new integrations.HttpLambdaIntegration("AiParseInt", aiParseFn), authorizer: jwtAuthorizer });
    httpApi.addRoutes({ path: "/weddings", methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], integration: crudInt, authorizer: jwtAuthorizer });
    httpApi.addRoutes({ path: "/weddings/{weddingId}", methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.DELETE], integration: crudInt, authorizer: jwtAuthorizer });

    this.apiUrl = httpApi.apiEndpoint;
  }
}