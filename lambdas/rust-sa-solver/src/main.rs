// Workers 1-8: Rust Simulated Annealing Solver for AWS Lambda (provided.al2023)

use aws_sdk_s3::Client as S3Client;
use lambda_runtime::{run, service_fn, Error, LambdaEvent};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

// Fast tiny random number generator (no extra crate needed)
struct FastRng {
    state: u64,
}

impl FastRng {
    fn new(seed: u64) -> Self {
        let mut s = seed.wrapping_add(0x9E37_79B9_7F4A_7C15);
        s = (s ^ (s >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        s = (s ^ (s >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        let state = s ^ (s >> 31);
        Self { state: if state == 0 { 1 } else { state } }
    }

    #[inline(always)]
    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    #[inline(always)]
    fn gen_range(&mut self, upper: usize) -> usize {
        ((self.next_u64() as u128 * upper as u128) >> 64) as usize
    }

    #[inline(always)]
    fn gen_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / (1u64 << 53) as f64)
    }
}

// --- Input & Output JSON shapes (matches shared/types.ts) ---
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkerEvent {
    problem_ref: Option<S3Ref>,
    problem: Option<SolverProblem>,
    worker_config: WorkerConfig,
}

#[derive(Deserialize)]
struct S3Ref {
    bucket: String,
    key: String,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WorkerConfig {
    worker_id: String,
    seed: u64,
    weight_profile: String,
    time_budget_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SolverProblem {
    extreme_grudge_radius_m: f64,
    tables: Vec<TableInfo>,
    table_dist_matrix: Vec<Vec<f64>>,
    blocks: Vec<BlockInfo>,
    edges: Vec<EdgeInfo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TableInfo {
    capacity: usize,
    tags: Vec<String>,
    dist_food: f64,
    dist_dj: f64,
    dist_exit: f64,
    pinned: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BlockInfo {
    size: usize,
    has_elderly: bool,
    has_kid: bool,
    kid_avg_age: i32,
    needs: Vec<String>,
    side: String,
    family_idx: usize,
    drama_degree: usize,
    pinned_table_idx: i32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EdgeInfo {
    a: usize,
    b: usize,
    #[serde(rename = "type")]
    edge_type: String,
    weight: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScoreBreakdown {
    total_score: i64,
    hard_grudge_violations: usize,
    extreme_grudge_violations: usize,
    soft_grudge_violations: usize,
    accessibility_violations: usize,
    elderly_avg_food_dist_m: f64,
    elderly_min_dj_dist_m: f64,
    friend_pairs_together: usize,
    family_cluster_score: i64,
    lonely_tables_count: usize,
    min_enemy_dist_m: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SolverResult {
    worker_id: String,
    engine: &'static str,
    weight_profile: String,
    iterations: u64,
    elapsed_ms: u64,
    assignment: Vec<usize>,
    breakdown: ScoreBreakdown,
}

// --- Penalty/Bonus weights per strategy ---
#[derive(Clone, Copy, PartialEq, Eq)]
enum EdgeKind { HardGrudge, ExtremeGrudge, SoftGrudge, BestFriends, MustNeighbor }

struct AdjEdge { other: usize, kind: EdgeKind, weight: i64 }

struct Weights {
    hard_grudge: i64,
    extreme_grudge: i64,
    soft_grudge: i64,
    friend_bonus: i64,      // Negative = reward
    family_bonus: i64,      // Negative = reward
    elderly_food_mult: i64,
    elderly_dj_penalty: i64,
    lonely_penalty: i64,
}

impl Weights {
    fn for_profile(profile: &str) -> Self {
        match profile {
            "zero_drama" => Self {
                hard_grudge: 250_000, extreme_grudge: 35_000, soft_grudge: 1_500,
                friend_bonus: -25, family_bonus: -20,
                elderly_food_mult: 5, elderly_dj_penalty: 80, lonely_penalty: 120,
            },
            "family_cluster" => Self {
                hard_grudge: 100_000, extreme_grudge: 12_000, soft_grudge: 600,
                friend_bonus: -60, family_bonus: -55,
                elderly_food_mult: 6, elderly_dj_penalty: 90, lonely_penalty: 200,
            },
            "elders_first" => Self {
                hard_grudge: 100_000, extreme_grudge: 12_000, soft_grudge: 600,
                friend_bonus: -30, family_bonus: -25,
                elderly_food_mult: 20, elderly_dj_penalty: 240, lonely_penalty: 150,
            },
            _ => Self { // "balanced"
                hard_grudge: 100_000, extreme_grudge: 10_000, soft_grudge: 500,
                friend_bonus: -30, family_bonus: -25,
                elderly_food_mult: 8, elderly_dj_penalty: 80, lonely_penalty: 150,
            },
        }
    }
}

struct SolverCtx {
    n_blocks: usize,
    n_tables: usize,
    extreme_radius_cm: i32,
    neighbor_radius_cm: i32,
    table_cap: Vec<usize>,
    table_has_ground: Vec<bool>,
    table_has_near_food: Vec<bool>,
    table_has_quiet: Vec<bool>,
    table_dist_food_cm: Vec<i32>,
    table_dist_dj_cm: Vec<i32>,
    table_dist_exit_cm: Vec<i32>,
    table_pinned: Vec<bool>,
    dist_cm: Vec<i32>,
    b_size: Vec<usize>,
    b_elderly: Vec<bool>,
    b_needs_food: Vec<bool>,
    b_needs_quiet: Vec<bool>,
    b_needs_ground: Vec<bool>,
    b_has_kid: Vec<bool>,
    b_kid_age: Vec<i32>,
    b_side_code: Vec<u8>,
    b_family: Vec<usize>,
    b_drama: Vec<usize>,
    b_pinned_table: Vec<i32>,
    adj: Vec<Vec<AdjEdge>>,
    weights: Weights,
}

impl SolverCtx {
    fn from_problem(prob: &SolverProblem, profile: &str) -> Self {
        let n_tables = prob.tables.len();
        let n_blocks = prob.blocks.len();
        let mut dist_cm = vec![0i32; n_tables * n_tables];
        for i in 0..n_tables {
            for j in 0..n_tables {
                dist_cm[i * n_tables + j] = (prob.table_dist_matrix[i][j] * 100.0).round() as i32;
            }
        }
        let mut adj: Vec<Vec<AdjEdge>> = (0..n_blocks).map(|_| Vec::new()).collect();
        for e in &prob.edges {
            let kind = match e.edge_type.as_str() {
                "HARD_GRUDGE" => EdgeKind::HardGrudge,
                "EXTREME_GRUDGE" => EdgeKind::ExtremeGrudge,
                "SOFT_GRUDGE" => EdgeKind::SoftGrudge,
                "MUST_NEIGHBOR" => EdgeKind::MustNeighbor,
                _ => EdgeKind::BestFriends,
            };
            adj[e.a].push(AdjEdge { other: e.b, kind, weight: e.weight });
            adj[e.b].push(AdjEdge { other: e.a, kind, weight: e.weight });
        }
        let has_tag = |tags: &[String], needle: &str| tags.iter().any(|t| t == needle);
        Self {
            n_blocks, n_tables,
            extreme_radius_cm: (prob.extreme_grudge_radius_m * 100.0).round() as i32,
            neighbor_radius_cm: 650,
            table_cap: prob.tables.iter().map(|t| t.capacity).collect(),
            table_has_ground: prob.tables.iter().map(|t| has_tag(&t.tags, "ground") || has_tag(&t.tags, "easy_exit")).collect(),
            table_has_near_food: prob.tables.iter().map(|t| has_tag(&t.tags, "near_food")).collect(),
            table_has_quiet: prob.tables.iter().map(|t| has_tag(&t.tags, "quiet")).collect(),
            table_dist_food_cm: prob.tables.iter().map(|t| (t.dist_food * 100.0).round() as i32).collect(),
            table_dist_dj_cm: prob.tables.iter().map(|t| (t.dist_dj * 100.0).round() as i32).collect(),
            table_dist_exit_cm: prob.tables.iter().map(|t| (t.dist_exit * 100.0).round() as i32).collect(),
            table_pinned: prob.tables.iter().map(|t| t.pinned).collect(),
            dist_cm,
            b_size: prob.blocks.iter().map(|b| b.size).collect(),
            b_elderly: prob.blocks.iter().map(|b| b.has_elderly).collect(),
            b_needs_food: prob.blocks.iter().map(|b| has_tag(&b.needs, "near_food")).collect(),
            b_needs_quiet: prob.blocks.iter().map(|b| has_tag(&b.needs, "quiet")).collect(),
            b_needs_ground: prob.blocks.iter().map(|b| has_tag(&b.needs, "wheelchair") || has_tag(&b.needs, "easy_exit")).collect(),
            b_has_kid: prob.blocks.iter().map(|b| b.has_kid).collect(),
            b_kid_age: prob.blocks.iter().map(|b| b.kid_avg_age).collect(),
            b_side_code: prob.blocks.iter().map(|b| match b.side.as_str() { "bride" => 1, "groom" => 2, _ => 0 }).collect(),
            b_family: prob.blocks.iter().map(|b| b.family_idx).collect(),
            b_drama: prob.blocks.iter().map(|b| b.drama_degree).collect(),
            b_pinned_table: prob.blocks.iter().map(|b| b.pinned_table_idx).collect(),
            adj,
            weights: Weights::for_profile(profile),
        }
    }

    #[inline(always)]
    fn dist(&self, t1: usize, t2: usize) -> i32 { self.dist_cm[t1 * self.n_tables + t2] }

    // Score for putting block `b` at table `t` (wheelchair, elderly food/DJ/exit)
    #[inline(always)]
    fn unary_cost(&self, b: usize, t: usize) -> i64 {
        let mut c: i64 = 0;
        if self.b_needs_ground[b] && !self.table_has_ground[t] { c += 25_000; }
        if self.b_elderly[b] || self.b_needs_food[b] {
            let food_m = (self.table_dist_food_cm[t] / 100) as i64;
            let exit_m = (self.table_dist_exit_cm[t] / 100) as i64;
            let dj_m = (self.table_dist_dj_cm[t] / 100) as i64;
            if food_m > 8 { c += (food_m - 8) * self.weights.elderly_food_mult; }
            if !self.table_has_near_food[t] && self.b_needs_food[b] { c += 50; }
            if dj_m < 14 { c += (14 - dj_m) * (self.weights.elderly_dj_penalty / 4); }
            if exit_m > 15 { c += (exit_m - 15) * 3; }
        }
        if self.b_needs_quiet[b] && !self.table_has_quiet[t] { c += 45; }
        c
    }

    // Score between two related blocks at tables `t1` and `t2`
    #[inline(always)]
    fn edge_cost(&self, kind: EdgeKind, weight: i64, t1: usize, t2: usize) -> i64 {
        match kind {
            EdgeKind::HardGrudge => if t1 == t2 { self.weights.hard_grudge } else { 0 },
            EdgeKind::ExtremeGrudge => {
                if t1 == t2 { self.weights.hard_grudge + self.weights.extreme_grudge }
                else {
                    let d = self.dist(t1, t2);
                    if d <= self.extreme_radius_cm { self.weights.extreme_grudge }
                    else if d <= 1200 { ((1200 - d) / 10) as i64 }
                    else { 0 }
                }
            }
            EdgeKind::SoftGrudge => if t1 == t2 { self.weights.soft_grudge * weight } else { 0 },
            EdgeKind::BestFriends => {
                if t1 == t2 { self.weights.friend_bonus * weight }
                else if self.dist(t1, t2) <= self.neighbor_radius_cm { (self.weights.friend_bonus * weight) / 3 }
                else { 0 }
            }
            EdgeKind::MustNeighbor => {
                if t1 == t2 || self.dist(t1, t2) <= self.neighbor_radius_cm { 0 } else { 15_000 }
            }
        }
    }

    // Table overflow guard + lonely table penalty + same-family/kids-play bonuses
    #[inline(always)]
    fn table_group_cost(&self, t: usize, members: &[usize], used: usize) -> i64 {
        let mut c: i64 = 0;
        if used > self.table_cap[t] { c += ((used - self.table_cap[t]) as i64) * 500_000; }
        if used > 0 && used <= 2 { c += self.weights.lonely_penalty; }
        for i in 0..members.len() {
            for j in (i + 1)..members.len() {
                let (a, b) = (members[i], members[j]);
                if self.b_family[a] == self.b_family[b] { c += self.weights.family_bonus; }
                else if self.b_side_code[a] != 0 && self.b_side_code[a] == self.b_side_code[b] { c -= 5; }
                if self.b_has_kid[a] && self.b_has_kid[b] && (self.b_kid_age[a] - self.b_kid_age[b]).abs() <= 3 {
                    c -= 10;
                }
            }
        }
        c
    }

    fn full_score(&self, assign: &[usize], tb: &[Vec<usize>], tu: &[usize]) -> i64 {
        let mut total: i64 = 0;
        for b in 0..self.n_blocks {
            total += self.unary_cost(b, assign[b]);
            for e in &self.adj[b] {
                if b < e.other { total += self.edge_cost(e.kind, e.weight, assign[b], assign[e.other]); }
            }
        }
        for t in 0..self.n_tables { total += self.table_group_cost(t, &tb[t], tu[t]); }
        total
    }

    // Fast delta helper: ONLY checks the moved blocks & 2 touched tables
    #[inline(always)]
    fn local_cost(
        &self, moved: &[usize], tables: &[usize], stamp: &mut [u32], gen: u32,
        assign: &[usize], tb: &[Vec<usize>], tu: &[usize],
    ) -> i64 {
        let mut c: i64 = 0;
        for &b in moved {
            c += self.unary_cost(b, assign[b]);
            for e in &self.adj[b] {
                if stamp[e.other] != gen || b < e.other {
                    c += self.edge_cost(e.kind, e.weight, assign[b], assign[e.other]);
                }
            }
        }
        for &t in tables { c += self.table_group_cost(t, &tb[t], tu[t]); }
        c
    }

    // STAGE 1: Smart Greedy Draft (Pinned -> Elderly -> High Drama -> Big Blocks -> Rest)
    fn build_initial_draft(&self, rng: &mut FastRng) -> (Vec<usize>, Vec<Vec<usize>>, Vec<usize>) {
        let mut assign = vec![usize::MAX; self.n_blocks];
        let mut tb: Vec<Vec<usize>> = (0..self.n_tables).map(|_| Vec::with_capacity(8)).collect();
        let mut tu = vec![0usize; self.n_tables];
        let mut order: Vec<usize> = Vec::with_capacity(self.n_blocks);

        for b in 0..self.n_blocks {
            if self.b_pinned_table[b] >= 0 {
                let t = self.b_pinned_table[b] as usize;
                assign[b] = t;
                tb[t].push(b);
                tu[t] += self.b_size[b];
            } else {
                order.push(b);
            }
        }

        order.sort_by_key(|&b| {
            let tier = if self.b_elderly[b] || self.b_needs_food[b] { 0 }
                else if self.b_drama[b] > 0 { 1 }
                else if self.b_size[b] >= 3 { 2 }
                else { 3 };
            (tier, std::cmp::Reverse(self.b_size[b]), std::cmp::Reverse(self.b_drama[b]))
        });

        // Slight shuffle inside small chunks so parallel workers start differently
        for chunk in order.chunks_mut(6) {
            if chunk.len() > 1 && rng.gen_range(2) == 0 {
                chunk.swap(rng.gen_range(chunk.len()), rng.gen_range(chunk.len()));
            }
        }

        for b in order {
            let mut best_t: Option<usize> = None;
            let mut best_c = i64::MAX;
            for t in 0..self.n_tables {
                if self.table_pinned[t] || tu[t] + self.b_size[b] > self.table_cap[t] { continue; }
                let mut c = self.unary_cost(b, t);
                for e in &self.adj[b] {
                    if assign[e.other] != usize::MAX {
                        c += self.edge_cost(e.kind, e.weight, t, assign[e.other]);
                    }
                }
                for &ob in &tb[t] {
                    if self.b_family[ob] == self.b_family[b] { c += self.weights.family_bonus; }
                }
                if self.table_cap[t] - (tu[t] + self.b_size[b]) == 1 { c += 8; }
                c += rng.gen_range(12) as i64;
                if c < best_c { best_c = c; best_t = Some(t); }
            }
            // If hall is 100% full and fragmented, pick least-full table; Stage 2 repairs it
            let t = best_t.unwrap_or_else(|| {
                (0..self.n_tables)
                    .filter(|&t| !self.table_pinned[t])
                    .max_by_key(|&t| (self.table_cap[t] as i32) - (tu[t] as i32))
                    .unwrap_or(0)
            });
            assign[b] = t;
            tb[t].push(b);
            tu[t] += self.b_size[b];
        }
        (assign, tb, tu)
    }

    fn compute_breakdown(&self, assign: &[usize], tb: &[Vec<usize>], tu: &[usize], total: i64) -> ScoreBreakdown {
        let (mut hard_v, mut ext_v, mut soft_v, mut access_v, mut friends_ok) = (0, 0, 0, 0, 0);
        let mut family_score: i64 = 0;
        let mut min_enemy_cm = i32::MAX;

        for b in 0..self.n_blocks {
            if self.b_needs_ground[b] && !self.table_has_ground[assign[b]] { access_v += 1; }
            for e in &self.adj[b] {
                if b >= e.other { continue; }
                let (t1, t2) = (assign[b], assign[e.other]);
                match e.kind {
                    EdgeKind::HardGrudge => {
                        if t1 == t2 { hard_v += 1; min_enemy_cm = 0; }
                        else { min_enemy_cm = min_enemy_cm.min(self.dist(t1, t2)); }
                    }
                    EdgeKind::ExtremeGrudge => {
                        let d = if t1 == t2 { 0 } else { self.dist(t1, t2) };
                        min_enemy_cm = min_enemy_cm.min(d);
                        if t1 == t2 { hard_v += 1; ext_v += 1; }
                        else if d <= self.extreme_radius_cm { ext_v += 1; }
                    }
                    EdgeKind::SoftGrudge => if t1 == t2 { soft_v += 1; },
                    EdgeKind::BestFriends => if t1 == t2 { friends_ok += 1; },
                    EdgeKind::MustNeighbor => {}
                }
            }
        }

        let (mut ef_sum, mut ec, mut emin_dj) = (0.0, 0usize, i32::MAX);
        for b in 0..self.n_blocks {
            if self.b_elderly[b] {
                ef_sum += (self.table_dist_food_cm[assign[b]] as f64) / 100.0;
                ec += 1;
                emin_dj = emin_dj.min(self.table_dist_dj_cm[assign[b]]);
            }
        }

        let mut lonely = 0;
        for t in 0..self.n_tables {
            if tu[t] > 0 && tu[t] <= 2 { lonely += 1; }
            for i in 0..tb[t].len() {
                for j in (i + 1)..tb[t].len() {
                    if self.b_family[tb[t][i]] == self.b_family[tb[t][j]] { family_score += 1; }
                }
            }
        }

        ScoreBreakdown {
            total_score: total,
            hard_grudge_violations: hard_v,
            extreme_grudge_violations: ext_v,
            soft_grudge_violations: soft_v,
            accessibility_violations: access_v,
            elderly_avg_food_dist_m: if ec > 0 { ((ef_sum / ec as f64) * 100.0).round() / 100.0 } else { 0.0 },
            elderly_min_dj_dist_m: if emin_dj < i32::MAX { (emin_dj as f64) / 100.0 } else { 0.0 },
            friend_pairs_together: friends_ok,
            family_cluster_score: family_score,
            lonely_tables_count: lonely,
            min_enemy_dist_m: if min_enemy_cm < i32::MAX { (min_enemy_cm as f64) / 100.0 } else { 99.0 },
        }
    }
}

#[inline(always)]
fn remove_block(list: &mut Vec<usize>, block: usize) {
    if let Some(pos) = list.iter().position(|&x| x == block) { list.swap_remove(pos); }
}

// STAGE 2: Simulated Annealing loop (Move A: Swap, Move B: Shift, Move C: Table Swap)
fn solve(prob: &SolverProblem, cfg: &WorkerConfig) -> SolverResult {
    let start = Instant::now();
    let ctx = SolverCtx::from_problem(prob, &cfg.weight_profile);
    let mut rng = FastRng::new(cfg.seed);

    let (mut assign, mut tb, mut tu) = ctx.build_initial_draft(&mut rng);
    let mut cur_score = ctx.full_score(&assign, &tb, &tu);
    let mut best_score = cur_score;
    let mut best_assign = assign.clone();

    let movable_blocks: Vec<usize> = (0..ctx.n_blocks).filter(|&b| ctx.b_pinned_table[b] < 0).collect();
    let movable_tables: Vec<usize> = (0..ctx.n_tables).filter(|&t| !ctx.table_pinned[t]).collect();
    let mut iterations: u64 = 0;

    if !movable_blocks.is_empty() && movable_tables.len() >= 2 {
        let budget_secs = Duration::from_millis(cfg.time_budget_ms.max(200)).as_secs_f64();
        let (t_start, t_end) = (4_000.0_f64, 5.0_f64);
        let mut temp = t_start;
        let mut stamp = vec![0u32; ctx.n_blocks];
        let mut gen: u32 = 0;
        let mut moved: Vec<usize> = Vec::with_capacity(16);

        loop {
            // Check clock once every 1024 tries to keep the loop super fast
            if (iterations & 1023) == 0 {
                let elapsed = start.elapsed().as_secs_f64();
                if elapsed >= budget_secs { break; }
                temp = t_start * (t_end / t_start).powf((elapsed / budget_secs).min(1.0));
            }
            iterations += 1;
            let roll = rng.gen_range(100);

            if roll < 50 && movable_blocks.len() >= 2 {
                // Move A: Swap two blocks on different tables
                let b1 = movable_blocks[rng.gen_range(movable_blocks.len())];
                let b2 = movable_blocks[rng.gen_range(movable_blocks.len())];
                let (t1, t2) = (assign[b1], assign[b2]);
                if t1 == t2 { continue; }
                let u1 = tu[t1] - ctx.b_size[b1] + ctx.b_size[b2];
                let u2 = tu[t2] - ctx.b_size[b2] + ctx.b_size[b1];
                let had_over = tu[t1] > ctx.table_cap[t1] || tu[t2] > ctx.table_cap[t2];
                if !had_over && (u1 > ctx.table_cap[t1] || u2 > ctx.table_cap[t2]) { continue; }

                gen = gen.wrapping_add(1);
                if gen == 0 { stamp.fill(0); gen = 1; }
                stamp[b1] = gen; stamp[b2] = gen;
                moved.clear(); moved.push(b1); moved.push(b2);
                let old_c = ctx.local_cost(&moved, &[t1, t2], &mut stamp, gen, &assign, &tb, &tu);

                assign[b1] = t2; assign[b2] = t1;
                tu[t1] = u1; tu[t2] = u2;
                remove_block(&mut tb[t1], b1); remove_block(&mut tb[t2], b2);
                tb[t1].push(b2); tb[t2].push(b1);

                let delta = ctx.local_cost(&moved, &[t1, t2], &mut stamp, gen, &assign, &tb, &tu) - old_c;
                if delta <= 0 || rng.gen_f64() < (-(delta as f64) / temp).exp() {
                    cur_score += delta;
                    if cur_score < best_score { best_score = cur_score; best_assign.copy_from_slice(&assign); }
                } else {
                    assign[b1] = t1; assign[b2] = t2;
                    tu[t1] = tu[t1] - ctx.b_size[b2] + ctx.b_size[b1];
                    tu[t2] = tu[t2] - ctx.b_size[b1] + ctx.b_size[b2];
                    remove_block(&mut tb[t1], b2); remove_block(&mut tb[t2], b1);
                    tb[t1].push(b1); tb[t2].push(b2);
                }
            } else if roll < 88 {
                // Move B: Shift one block to an open seat at another table
                let b = movable_blocks[rng.gen_range(movable_blocks.len())];
                let t1 = assign[b];
                let t2 = movable_tables[rng.gen_range(movable_tables.len())];
                if t1 == t2 || tu[t2] + ctx.b_size[b] > ctx.table_cap[t2] { continue; }

                gen = gen.wrapping_add(1);
                if gen == 0 { stamp.fill(0); gen = 1; }
                stamp[b] = gen;
                moved.clear(); moved.push(b);
                let old_c = ctx.local_cost(&moved, &[t1, t2], &mut stamp, gen, &assign, &tb, &tu);

                assign[b] = t2; tu[t1] -= ctx.b_size[b]; tu[t2] += ctx.b_size[b];
                remove_block(&mut tb[t1], b); tb[t2].push(b);

                let delta = ctx.local_cost(&moved, &[t1, t2], &mut stamp, gen, &assign, &tb, &tu) - old_c;
                if delta <= 0 || rng.gen_f64() < (-(delta as f64) / temp).exp() {
                    cur_score += delta;
                    if cur_score < best_score { best_score = cur_score; best_assign.copy_from_slice(&assign); }
                } else {
                    assign[b] = t1; tu[t1] += ctx.b_size[b]; tu[t2] -= ctx.b_size[b];
                    remove_block(&mut tb[t2], b); tb[t1].push(b);
                }
            } else {
                // Move C: Swap TWO ENTIRE TABLES at once
                let t1 = movable_tables[rng.gen_range(movable_tables.len())];
                let t2 = movable_tables[rng.gen_range(movable_tables.len())];
                if t1 == t2 || tu[t1] > ctx.table_cap[t2] || tu[t2] > ctx.table_cap[t1] { continue; }

                gen = gen.wrapping_add(1);
                if gen == 0 { stamp.fill(0); gen = 1; }
                moved.clear();
                for &b in &tb[t1] { stamp[b] = gen; moved.push(b); }
                for &b in &tb[t2] { stamp[b] = gen; moved.push(b); }
                if moved.is_empty() { continue; }
                let old_c = ctx.local_cost(&moved, &[t1, t2], &mut stamp, gen, &assign, &tb, &tu);

                for &b in &tb[t1] { assign[b] = t2; }
                for &b in &tb[t2] { assign[b] = t1; }
                tb.swap(t1, t2); tu.swap(t1, t2);

                let delta = ctx.local_cost(&moved, &[t1, t2], &mut stamp, gen, &assign, &tb, &tu) - old_c;
                if delta <= 0 || rng.gen_f64() < (-(delta as f64) / temp).exp() {
                    cur_score += delta;
                    if cur_score < best_score { best_score = cur_score; best_assign.copy_from_slice(&assign); }
                } else {
                    tb.swap(t1, t2); tu.swap(t1, t2);
                    for &b in &tb[t1] { assign[b] = t1; }
                    for &b in &tb[t2] { assign[b] = t2; }
                }
            }
        }
    }

    let mut best_tb: Vec<Vec<usize>> = (0..ctx.n_tables).map(|_| Vec::new()).collect();
    let mut best_tu = vec![0usize; ctx.n_tables];
    for (b, &t) in best_assign.iter().enumerate() { best_tb[t].push(b); best_tu[t] += ctx.b_size[b]; }
    let verified_total = ctx.full_score(&best_assign, &best_tb, &best_tu);
    let breakdown = ctx.compute_breakdown(&best_assign, &best_tb, &best_tu, verified_total);

    SolverResult {
        worker_id: cfg.worker_id.clone(),
        engine: "rust-sa",
        weight_profile: cfg.weight_profile.clone(),
        iterations,
        elapsed_ms: start.elapsed().as_millis() as u64,
        assignment: best_assign,
        breakdown,
    }
}

async fn function_handler(event: LambdaEvent<WorkerEvent>) -> Result<SolverResult, Error> {
    let prob = if let Some(inline) = event.payload.problem {
        inline
    } else if let Some(s3_ref) = event.payload.problem_ref {
        let aws_cfg = aws_config::load_from_env().await;
        let s3 = S3Client::new(&aws_cfg);
        let obj = s3.get_object().bucket(s3_ref.bucket).key(s3_ref.key).send().await?;
        let bytes = obj.body.collect().await?.into_bytes();
        serde_json::from_slice(&bytes)?
    } else {
        return Err("WorkerEvent must supply either problemRef or inline problem".into());
    };
    Ok(solve(&prob, &event.payload.worker_config))
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    run(service_fn(function_handler)).await
}