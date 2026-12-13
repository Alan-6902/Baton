import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parseReceipt as validateReceipt, type Receipt, type Ref } from '../contracts.js';
import { TERMINAL_FRAME_STATES } from '../schedule/reports.js';
import { Scheduler } from '../schedule/scheduler.js';
import { asObservation, parseReceipt, verifiedEvent } from './orca-receipt.js';
import type { RunStore } from '../schedule/run-store.js';
import type { Claim, Observation, RunPlan, RunView } from '../schedule/types.js';
import type { Executor } from './local.js';

export type OrcaRequest = Pick<Claim, 'ref' | 'requestId' | 'ownerEpoch' | 'workspaceKey'>;

interface IsolatedSession {
  readonly worktree: string;
  readonly handle: string;
  submit(request: OrcaRequest): Promise<unknown>;
  lookup(request: OrcaRequest): Promise<unknown>;
  ownerOf(request: OrcaRequest): unknown;
}

// 由受控测试持有的对象能力；不提供命令、宿主探测、环境变量或配置包入口。
export interface IsolatedOrca {
  readonly plan: RunPlan;
  readonly root: string;
  readonly store: RunStore;
  readonly session: IsolatedSession;
  current(): IsolatedSession | undefined;
  discover(): {
    truncated: boolean;
    worktrees: readonly { path: string; hostId: string; address: { environment: string; worktree: string } }[];
  };
}

export class OrcaExecutor implements Executor {
  readonly backend = 'orca' as const;
  readonly #port?: IsolatedOrca;
  readonly #scheduler?: Scheduler;
  readonly #origin?: { session: IsolatedSession; handle: string; worktree: string; root: string; plan: RunPlan };
  #permit?: Claim;
  #pending?: { requestId: string; result: Promise<RunView> };

  constructor(simulation?: IsolatedOrca) {
    this.#port = simulation;
    if (simulation?.session) {
      const { session, root, plan } = simulation;
      this.#origin = { session, root, plan, handle: session.handle, worktree: session.worktree };
      this.#scheduler = new Scheduler(simulation.store);
    }
  }

  // 真实桌面握手尚未验证。只允许测试端注入的原会话对象，不采信同名、同号或自报权限。
  #session(): IsolatedSession {
    const port = this.#port;
    const origin = this.#origin;
    try {
      if (port && origin && port.current() === origin.session && port.session === origin.session &&
          port.plan === origin.plan && port.root === origin.root && port.session.handle === origin.handle &&
          port.session.worktree === origin.worktree) {
        const { truncated, worktrees } = port.discover();
        const matches = worktrees.filter(w => w.hostId === 'local' && w.address.environment === 'local' && w.path === origin.root);
        if (truncated === false && matches.length === 1 && matches[0].address.worktree === origin.worktree &&
            /^identity:wt2:local:[A-Za-z0-9_-]+$/.test(origin.worktree) &&
            /^term_[A-Za-z0-9_-]+$/.test(origin.handle) && realpathSync(origin.root) === origin.root) {
          return origin.session;
        }
      }
    } catch {
      // 不回显发现源的路径、诊断或正文。
    }
    throw new Error('orca-unverified');
  }

  async startRun(plan: RunPlan, requestId: string): Promise<RunView> {
    const port = this.#port;
    if (!port || plan !== port.plan || plan.backend !== this.backend || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(requestId)) {
      throw new Error('orca-unverified');
    }
    this.#session();
    // Baton 仅认领协调入口，团队的监督和派发只归外部协调方。
    const roots = plan.units.filter(unit => !unit.dependsOn.length);
    const entry = roots[0];
    const key = `ws-${createHash('sha256').update(port.root).digest('hex').slice(0, 16)}`;
    if (roots.length !== 1 || !entry.rootSafe || !entry.permissions.includes('coordinate') ||
        entry.workspaceBindingId !== plan.project.rootBindingId || entry.workspaceKey !== key) {
      throw new Error('orca-unverified');
    }
    if (this.#pending) {
      if (this.#pending.requestId !== requestId) throw new Error('request-conflict');
      return this.#pending.result;
    }
    const result = this.#run(port, entry.unitId, requestId);
    this.#pending = { requestId, result };
    try {
      return await result;
    } finally {
      this.#pending = undefined;
    }
  }

  async #run(port: IsolatedOrca, taskId: string, requestId: string): Promise<RunView> {
    const scheduler = this.#scheduler!;
    const { plan } = port;
    const prior = await port.store.readRun(plan.runId);
    if (!prior) {
      await scheduler.registerRun(plan);
    } else if (!isDeepStrictEqual(prior.plan, plan)) {
      throw new Error('request-conflict');
    }
    const existing = await scheduler.getCurrentClaim(plan.runId, taskId);
    if (existing) {
      if (existing.requestId !== requestId) throw new Error('request-conflict');
      if (!existing.attemptState || !TERMINAL_FRAME_STATES.has(existing.attemptState)) {
        return (await scheduler.reconcile(await this.observe(existing.ref))).view;
      }
      return scheduler.getRunView(plan.runId);
    }
    const claim = await scheduler.claim(plan.runId, taskId, requestId);
    if (claim.fresh) {
      this.#permit = claim;
      await this.start(claim);
    }
    return scheduler.getRunView(plan.runId);
  }

  async #event(claim: Claim, action: 'submit' | 'lookup') {
    const request = Object.freeze({ ref: claim.ref, requestId: claim.requestId,
      ownerEpoch: claim.ownerEpoch, workspaceKey: claim.workspaceKey });
    try {
      const session = this.#session();
      const raw = await session[action](request);
      if (session !== this.#session()) return undefined;
      const event = verifiedEvent(raw, claim, session.ownerOf(request), session.worktree, session.handle);
      // 启动回执最多证明送达，只有后续按原请求独立核对的状态才可结算。
      if (action === 'submit' && event.state !== 'ready') return undefined;
      return event;
    } catch {
      // 包括回执丢失。绝不复制原始异常或再次提交，只能按已落盘的请求身份查询。
      return undefined;
    }
  }

  async start(claim: Claim): Promise<Receipt> {
    if (!claim || this.#permit !== claim) throw new Error('orca-unverified');
    this.#permit = undefined;
    const event = await this.#event(claim, 'submit');
    const observation = asObservation(claim, event);
    await this.#scheduler!.reconcile(observation);
    return event ? parseReceipt(event, claim) : validateReceipt({
      ref: claim.ref, requestId: claim.requestId, source: this.backend, ownerEpoch: claim.ownerEpoch,
      state: 'unknown', observedAt: observation.observedAt, reasonCode: 'source-unavailable',
    });
  }

  async #claim(ref: Ref): Promise<Claim> {
    const target = Object.freeze({ ...ref });
    if (!this.#port || target.runId !== this.#port.plan.runId) throw new Error('orca-unverified');
    const claim = await this.#scheduler!.getCurrentClaim(target.runId, target.taskId);
    if (!claim || claim.backend !== this.backend || !isDeepStrictEqual(claim.ref, target)) {
      throw new Error('orca-unverified');
    }
    return claim;
  }

  async observe(ref: Ref): Promise<Observation> {
    const claim = await this.#claim(ref);
    return asObservation(claim, await this.#event(claim, 'lookup'));
  }

  async cancel(ref: Ref): Promise<Observation> {
    // 未有独立的原生停止证明，不执行停止，也不释放占用。
    return asObservation(await this.#claim(ref));
  }
}
