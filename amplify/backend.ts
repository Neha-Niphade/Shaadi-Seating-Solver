import { defineBackend } from "@aws-amplify/backend";
import { auth } from "./auth/resource";
import { storage } from "./storage/resource";
import { SeatingSolverStack } from "./custom/seating-stack";

const backend = defineBackend({ auth, storage });

const seatingStack = new SeatingSolverStack(
  backend.createStack("SeatingSolverStack"),
  "SeatingResources",
  {
    userPoolId: backend.auth.resources.userPool.userPoolId,
    userPoolClientId: backend.auth.resources.userPoolClient.userPoolClientId,
    plannerAlertEmail: process.env.ALERT_EMAIL,
  }
);

backend.addOutput({
  custom: { seatingApiUrl: seatingStack.apiUrl },
});