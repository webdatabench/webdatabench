// The model-endpoint fidelity gate. A campaign graded through another way of reaching the agent model than the posted
// campaigns used (for example the Claude Code CLI instead of the upstream OpenAI-compatible proxy) publishes provider
// rows only if its own control round matches the posted campaign's control round on the same tasks: for each control,
// the paired difference (this campaign minus the posted one, over tasks both graded) has a 95% operator-clustered
// bootstrap interval that contains 0, and this campaign's control gates pass. The result goes in the core run's
// manifest as `fidelity`, and the core run refuses to start without a passing gate when the backend differs.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { pairedGap, type Interval } from "../../measure/stats.ts";
import { operatorCluster } from "../../measure/v3.ts";
import { V3_CONTROLS, type V3Control } from "./attempt.ts";
import { campaignPaths, loadFrozen } from "./freeze.ts";

/** The backend the posted v3 campaigns were graded through. */
export const UPSTREAM_MODEL_BACKEND = "openai-compatible-proxy";

const result = z.discriminatedUnion("kind", [z.object({ kind: z.literal("valid"), success: z.boolean() }), z.object({ kind: z.literal("invalid"), reason: z.string() })]);
const verdictSchema = z.object({
  final: z.object({ kind: z.string(), round: z.union([z.literal(0), z.literal(1)]).optional() }).passthrough(),
  rounds: z.array(z.object({ runId: z.string(), gates: z.record(z.string(), z.object({ pass: z.boolean(), valid: z.number(), successes: z.number() }).passthrough()), tasks: z.array(z.object({ taskId: z.string(), noTool: result, correctPage: result })) }).passthrough()).min(1),
}).passthrough();
type VerdictTask = z.infer<typeof verdictSchema>["rounds"][number]["tasks"][number];

export type ControlComparison = {
  readonly control: V3Control;
  readonly ours: { readonly valid: number; readonly successes: number };
  readonly posted: { readonly valid: number; readonly successes: number };
  readonly pairedTasks: number;
  /** This campaign minus the posted campaign, on tasks both graded. */
  readonly difference: number | null;
  readonly ci: Interval;
  readonly withinInterval: boolean;
};

export type Fidelity = {
  readonly pass: boolean;
  readonly modelBackend: string;
  readonly against: { readonly campaign: string; readonly runId: string };
  readonly ours: { readonly campaign: string; readonly runId: string; readonly gatesPass: boolean };
  readonly rule: string;
  readonly controls: readonly ControlComparison[];
};

export const FIDELITY_RULE = "For each control, the paired difference (this campaign minus the posted campaign, on tasks both graded) has a 95% operator-clustered bootstrap interval containing 0, and this campaign's control gates pass.";

const pick = (t: VerdictTask, c: V3Control) => (c === "no-tool" ? t.noTool : t.correctPage);

/** Pure comparison of two control rounds. `site` maps a task to its operator cluster. */
export function compareControls({ ours, posted, site }: { ours: readonly VerdictTask[]; posted: readonly VerdictTask[]; site: (taskId: string) => string }): ControlComparison[] {
  return V3_CONTROLS.map((control) => {
    const outcomes = (tasks: readonly VerdictTask[]) =>
      tasks.flatMap((t) => {
        const r = pick(t, control);
        return r.kind === "valid" ? [{ taskId: t.taskId, site: site(t.taskId), value: r.success ? 1 : 0 }] : [];
      });
    const a = outcomes(ours);
    const b = outcomes(posted);
    const gap = pairedGap(a, b);
    const [low, high] = gap.ci;
    // With no disagreement on any task the interval is [0, 0], which contains 0.
    const withinInterval = gap.pairedTasks > 0 && low !== null && high !== null && low <= 1e-12 && high >= -1e-12;
    return { control, ours: { valid: a.length, successes: a.filter((o) => o.value === 1).length }, posted: { valid: b.length, successes: b.filter((o) => o.value === 1).length }, pairedTasks: gap.pairedTasks, difference: gap.difference, ci: gap.ci, withinInterval };
  });
}

async function decidingRound(repo: string, campaign: string) {
  const v = verdictSchema.parse(JSON.parse(await readFile(join(campaignPaths(repo, campaign).dir, "controls-verdict.json"), "utf8")));
  const round = v.rounds[v.final.round ?? v.rounds.length - 1] ?? v.rounds[v.rounds.length - 1];
  if (!round) throw new Error(`${campaign}: controls-verdict.json has no round`);
  return { verdict: v, round };
}

/** Compares this campaign's deciding control round with a posted campaign's, on the same frozen tasks. */
export async function fidelityGate({ repo, campaign, against, modelBackend }: { repo: string; campaign: string; against: string; modelBackend: string }): Promise<Fidelity> {
  const frozen = await loadFrozen({ repo, campaign, implementation: "may-differ" });
  const site = new Map(frozen.core.map((t) => [t.task.id, operatorCluster({ source: t.source, operator: t.operator })]));
  const mine = await decidingRound(repo, campaign);
  const theirs = await decidingRound(repo, against);
  const controls = compareControls({ ours: mine.round.tasks, posted: theirs.round.tasks, site: (id) => site.get(id) ?? id });
  const gatesPass = Object.values(mine.round.gates).every((g) => g.pass) && mine.verdict.final.kind === "providers-may-run";
  return {
    pass: gatesPass && controls.every((c) => c.withinInterval),
    modelBackend,
    against: { campaign: against, runId: theirs.round.runId },
    ours: { campaign, runId: mine.round.runId, gatesPass },
    rule: FIDELITY_RULE,
    controls,
  };
}

export const fidelitySchema = z.object({ pass: z.boolean(), modelBackend: z.string() }).passthrough();
