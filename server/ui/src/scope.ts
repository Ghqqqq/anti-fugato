import type { LiveJob, LiveRoom, LiveState } from "./types";

export type ScopeMode = "conversation" | "all";

export interface LiveScope {
  view: LiveState;
  mode: ScopeMode;
  available: boolean;
  counts: { here: number; all: number };
  elsewhereWaiting: number;
  isHere: (item: LiveJob | LiveRoom) => boolean;
}

export function scopeLive(live: LiveState, mode: ScopeMode): LiveScope {
  const root = live.viewer?.rootConversationId;
  const all = live.jobs.length + (live.rooms?.length ?? 0);
  if (!root) {
    return { view: live, mode: "all", available: false, counts: { here: all, all }, elsewhereWaiting: 0, isHere: () => true };
  }

  const jobHere = (job: LiveJob) => job.conversation?.rootId === root || !!job.conversationRoots?.includes(root);
  const jobs = live.jobs.filter(jobHere);
  const ids = new Set(jobs.map(job => job.id));
  const hasJobHere = (jobIds?: string[]) => jobIds?.some(id => ids.has(id)) ?? false;
  const roomHere = (room: LiveRoom) =>
    room.conversation?.rootId === root ||
    (room.members ?? []).some(member => hasJobHere(member.jobIds) || (member.latestJobId != null && ids.has(member.latestJobId)));
  const rooms = (live.rooms ?? []).filter(roomHere);
  const here = jobs.length + rooms.length;
  const view = mode === "all" ? live : {
    ...live,
    counts: live.scopedCounts ?? undefined,
    jobs,
    rooms,
    journal: (live.journal ?? []).filter(entry => entry.conversation?.rootId === root || hasJobHere(entry.jobIds))
  };
  return {
    view,
    mode,
    available: here < all,
    counts: { here, all },
    elsewhereWaiting: live.jobs.filter(job => job.status === "needs_answer" && !ids.has(job.id)).length,
    isHere: item => "roomId" in item ? roomHere(item) : jobHere(item)
  };
}
