# Wedding Seating Optimizer 🎯..

**An AWS-powered intelligent wedding seating arrangement system using parallel optimization, constraint solving, and serverless computing.**

> Seat 400 guests across 50 tables while minimizing conflicts, maximizing happiness, and respecting every seating constraint.

## 📌 Overview

Planning seating arrangements for large weddings is a complex combinatorial optimization problem.

Consider a wedding with:
- 400 guests
- 50 tables with 8 seats each
- Families that must sit together
- Couples who prefer to stay together
- Guests who should never share a table
- Elderly guests who need accessible seating
- Social preferences and family relationships

Manually finding an arrangement that satisfies all these requirements is extremely difficult.

Our solution automates this process using a hybrid optimization engine powered by **Rust, Python, Google OR-Tools, and AWS serverless services**.

The system generates multiple seating arrangements, evaluates them against hard and soft constraints, and returns the best three alternatives.

---

## 🎯 Key Features

- **Intelligent Guest Grouping:** Automatically combines couples and parent-child groups into indivisible seating units.
- **Hard Constraint Enforcement:** Prevents prohibited seating combinations and respects table capacities.
- **Soft Constraint Optimization:** Maximizes social compatibility and guest satisfaction.
- **Accessibility-Aware Seating:** Prioritizes elderly and differently-abled guests.
- **Parallel Optimization:** Runs multiple optimization strategies simultaneously.
- **Hybrid Solver Architecture:** Combines heuristic optimization with Google OR-Tools CP-SAT.
- **Interactive Hall Layout:** Visualizes tables and their positions in a 2D hall.
- **Drag-and-Drop Overrides:** Allows hosts to manually modify generated seating arrangements.
- **Pin and Re-Solve:** Locks preferred seating assignments while optimizing the remaining guests.
- **Multiple Seating Alternatives:** Provides three distinct plans with different optimization priorities.

---

## 🧠 Optimization Approach

The seating problem is a combinatorial optimization problem. Trying every possible arrangement is computationally impractical.

We approach it in two stages.

### 1. Fevicol Grouping (Super-Nodes)

Instead of treating every guest independently, we combine guests who must sit together into larger units called **Super-Nodes**.

Examples:

| Group | Super-Node Size |
|---|---:|
| Mother + 2 children | 3 |
| Husband + Wife | 2 |
| Single guest | 1 |

A group is treated as one indivisible unit during optimization.

This reduces the search space and ensures mandatory seating relationships are preserved.

**Oversized family groups:** If a group exceeds the capacity of the largest available table, the preprocessor can split it into linked subgroups with a neighboring-table preference, provided the constraints permit it.

### 2. Constraint Classification

All seating requirements are divided into two categories.

#### A. Hard Constraints

These rules cannot be violated.

| Constraint | Description |
|---|---|
| Table Capacity | Total assigned group sizes must not exceed available seats. |
| Extreme Grudges | Certain guests cannot share a table. |
| Physical Separation | Some guests must maintain a minimum distance between tables. |
| Parent-Child Grouping | Young children must remain with their designated parent or guardian. |
| Accessibility | Guests requiring accessible seating must be assigned to suitable tables. |
| Locked Assignments | Manually pinned seating arrangements must remain unchanged. |

#### B. Soft Constraints

These rules improve the quality of the arrangement but can be traded off.

| Preference | Optimization Goal |
|---|---|
| Elderly Guests | Prefer proximity to food and exits. |
| Noise Sensitivity | Keep elderly and noise-sensitive guests away from DJs and speakers. |
| Family Clustering | Prefer seating members of the same family together. |
| Friend Groups | Reward seating friends and familiar guests together. |
| Children's Groups | Prefer seating families with similarly aged children nearby. |
| Soft Grudges | Penalize uncomfortable seating combinations. |
| Table Balance | Avoid unnecessarily isolated or poorly distributed seating groups. |

---

## ⚙️ Optimization Engine

### Stage 1: Initial Seating Plan

A greedy heuristic creates an initial feasible seating arrangement.

The system prioritizes:

1. Elderly and accessibility-sensitive guests.
2. Guests with multiple high-conflict relationships.
3. Large family Super-Nodes.
4. Couples and smaller groups.
5. Remaining individual guests.

This creates a starting solution for the optimization engine.

### Stage 2: Simulated Annealing

The initial arrangement is improved using Simulated Annealing.

The objective is to minimize the total penalty score.

Example scoring model:

| Situation | Penalty / Reward |
|---|---:|
| Hard-rule violation | +100,000 |
| Extreme grudge proximity | +10,000 |
| Soft grudge | +500 |
| Elderly guest near DJ | +80 |
| Elderly guest far from food | +50 |
| Best friends seated together | -30 |

*These are illustrative weights; actual hard constraints are enforced separately.*

#### Optimization Moves

The solver repeatedly generates candidate arrangements using:

- **Swap:** Exchange two seating groups between tables.
- **Shift:** Move a group to another table with sufficient capacity.
- **Table Swap:** Exchange the assignments of two complete tables.

#### Acceptance Strategy

- Better solutions are accepted immediately.
- Slightly worse solutions may be accepted early in the search to escape local minima.
- As the temperature decreases, the solver becomes increasingly selective.
- The best feasible solution encountered is retained.

#### Incremental Score Calculation

Instead of recalculating the entire seating arrangement after every move, the solver recalculates only the affected tables and related constraints.

This reduces unnecessary computation during repeated optimization iterations.

---

## ☁️ AWS Architecture

The system uses a serverless, parallel execution architecture.

### Technology Stack

| Layer | Technology | Responsibility |
|---|---|---|
| Frontend | AWS Amplify | Application hosting and user interface |
| API Layer | Amazon API Gateway | API entry point |
| Orchestration | AWS Step Functions | Workflow orchestration and parallel execution |
| Optimization Workers | AWS Lambda + Rust | Heuristic optimization |
| Constraint Solver | AWS Lambda + Python + OR-Tools | Mathematical constraint solving |
| Database | Amazon DynamoDB | Wedding data and seating results |
| File Storage | Amazon S3 | CSV/Excel uploads and generated exports |

### High-Level Architecture

```mermaid
flowchart TD
    A[Wedding Host] --> B[AWS Amplify Frontend]
    B --> C[Amazon API Gateway]
    C --> D[AWS Step Functions]

    D --> E[Validate and Group Lambda]

    E --> F[Parallel Solver Execution]

    F --> G1[Rust Worker 1]
    F --> G2[Rust Worker 2]
    F --> G3[Rust Worker 3]
    F --> G4[Rust Worker 4]
    F --> G5[Rust Worker 5]
    F --> G6[Rust Worker 6]
    F --> G7[Rust Worker 7]
    F --> G8[Rust Worker 8]
    F --> G9[Python OR-Tools Worker]

    G1 --> H[Rank and Explain Lambda]
    G2 --> H
    G3 --> H
    G4 --> H
    G5 --> H
    G6 --> H
    G7 --> H
    G8 --> H
    G9 --> H

    H --> I[(Amazon DynamoDB)]
    H --> J[(Amazon S3)]
    I --> B
    J --> B
```

### Parallel Solver Strategy

The proposed architecture uses nine independent solver workers.

| Workers | Technology | Strategy |
|---|---|---|
| 1–4 | Rust Lambda | Balanced optimization |
| 5–6 | Rust Lambda | Strict grudge separation |
| 7–8 | Rust Lambda | Family clustering |
| 9 | Python + OR-Tools | Constraint-based optimization |

Each worker receives the same validated problem input but uses a different random seed or optimization strategy.

The results are collected and ranked to produce three distinct seating alternatives.

---

## 🔄 End-to-End Workflow

### Step 1: Wedding Data Input

The host provides three types of information.

**1. Hall Layout**

```json
{
  "hall": {
    "width": 40,
    "height": 30
  },
  "zones": {
    "food": { "x": 38, "y": 15 },
    "stage": { "x": 20, "y": 2 },
    "dj": { "x": 4, "y": 5 },
    "exit": { "x": 38, "y": 28 }
  },
  "tables": [
    {
      "id": "T1",
      "x": 34,
      "y": 14,
      "capacity": 8,
      "tags": ["near_food", "quiet"]
    },
    {
      "id": "T2",
      "x": 8,
      "y": 8,
      "capacity": 8,
      "tags": ["near_dj", "young_vibe"]
    }
  ]
}
```

**2. Guest Information**

Guests can be uploaded using CSV/Excel or entered manually.

```json
{
  "id": "G101",
  "name": "Dadi Ji",
  "ageGroup": "elderly",
  "side": "groom",
  "familyGroup": "Sharma_Core",
  "needs": ["near_food", "quiet"],
  "lockedTo": null
}
```

**3. Relationships and Preferences**

```json
[
  {
    "a": "G012",
    "b": "G045",
    "type": "EXTREME_GRUDGE",
    "note": "Stopped speaking in 2009"
  },
  {
    "a": "G088",
    "b": "G089",
    "type": "SOFT_GRUDGE"
  },
  {
    "a": "G010",
    "b": "G011",
    "type": "BEST_FRIENDS",
    "weight": 8
  }
]
```

### Step 2: Validation and Grouping

The first Lambda performs:

- Input validation.
- Guest and table capacity checks.
- Union-Find based guest grouping.
- Contradictory relationship detection.
- Accessibility feasibility checks.
- Precomputation of table-to-table and table-to-zone distances.

Invalid or contradictory inputs are reported before optimization begins.

### Step 3: Parallel Optimization

AWS Step Functions launches the solver workers.

Each worker:
1. Receives the prepared problem.
2. Generates an initial seating arrangement.
3. Runs its optimization strategy.
4. Returns the best feasible seating arrangement and score breakdown.

### Step 4: Ranking and Explanation

The final Lambda:

- Collects solver outputs.
- Validates hard constraints.
- Removes duplicate seating arrangements.
- Ranks feasible results.
- Selects the top three distinct plans.
- Generates human-readable explanations.

Example explanations:

- All couples and mandatory parent-child groups are seated together.
- Elderly guests are assigned to accessible tables near the buffet.
- Guests with extreme grudges are seated at sufficiently separated tables.
- Family clusters are preserved wherever possible.

### Step 5: Interactive Seating Visualization

The frontend displays the generated seating arrangement on an interactive 2D hall map.

Hosts can:

- View all tables and their occupants.
- Identify family and social clusters.
- Drag and drop guests or groups.
- Receive immediate constraint validation.
- Lock preferred assignments.
- Re-optimize the remaining seating arrangement.

---

## 🗄️ Database Design

### Amazon DynamoDB

DynamoDB acts as the primary database for structured application data.

Proposed entities:

| Entity | Information |
|---|---|
| Wedding | Wedding metadata and hall configuration |
| Guest | Guest profile and accessibility requirements |
| Table | Table capacity, coordinates and tags |
| Relationship | Family links, grudges and preferences |
| Seating Plan | Generated assignments and scores |
| Solver Job | Execution status and optimization metadata |

Example single-table key design:

| PK | SK |
|---|---|
| WEDDING#101 | META |
| WEDDING#101 | GUEST#G101 |
| WEDDING#101 | TABLE#T1 |
| WEDDING#101 | REL#R1 |
| WEDDING#101 | PLAN#V1 |
| WEDDING#101 | JOB#J101 |

Each guest, relationship, table and seating plan is stored as an individual item rather than combining the entire wedding into one oversized record.

### Amazon S3

Used for:
- Original CSV/Excel guest uploads.
- Processed input snapshots.
- Generated PDF/Excel seating plans.
- Large optimization result snapshots.

---

## 📂 Project Structure

Proposed repository structure:

```text
wedding-seating-optimizer/
│
├── frontend/
│   ├── components/
│   ├── hall-map/
│   └── pages/
│
├── backend/
│   ├── validation/
│   ├── grouping/
│   ├── ranking/
│   └── api/
│
├── solvers/
│   ├── rust/
│   │   ├── src/
│   │   └── Cargo.toml
│   │
│   └── ortools/
│       ├── solver.py
│       └── requirements.txt
│
├── infrastructure/
│   ├── step-functions/
│   ├── lambda/
│   └── dynamodb/
│
├── sample-data/
│   ├── guests.csv
│   └── hall-layout.json
│
├── docs/
│   └── architecture.md
│
└── README.md
```

---

## 🚀 Expected Outcomes

The proposed system aims to:

- Reduce manual effort in wedding seating planning.
- Generate multiple feasible seating arrangements.
- Minimize interpersonal conflicts.
- Improve accessibility and guest comfort.
- Explore parallel execution for faster optimization.
- Provide explainable, editable seating recommendations.

The initial benchmark target is to explore sub-second heuristic optimization and approximately 1–2-second parallel solver execution for a representative 400-guest problem. Actual performance will depend on input complexity, Lambda startup, orchestration overhead and constraint density.

---

## 🛣️ Roadmap

- [ ] Design guest, relationship and hall data models.
- [ ] Implement CSV/Excel ingestion.
- [ ] Build guest validation and Super-Node grouping.
- [ ] Implement hard and soft constraint evaluation.
- [ ] Develop initial greedy seating algorithm.
- [ ] Implement Rust-based Simulated Annealing.
- [ ] Integrate Python Google OR-Tools CP-SAT.
- [ ] Deploy parallel workers using AWS Lambda.
- [ ] Orchestrate workers with AWS Step Functions.
- [ ] Integrate Amazon DynamoDB and S3.
- [ ] Build interactive 2D hall visualization.
- [ ] Implement drag-and-drop overrides and pin-and-resolve.
- [ ] Benchmark execution time and solution quality.

---

## 💡 Future Scope

- AI-assisted relationship and preference input.
- Dynamic seating recommendations based on guest feedback.
- Support for weddings with different hall configurations.
- Improved optimization using adaptive search strategies.
- Real-time collaborative seating modifications.
- Explainable constraint and happiness
