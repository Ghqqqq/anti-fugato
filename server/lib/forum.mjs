import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { storedConversation } from "./conversation.mjs";
import { stripTerminalControl, truncateText } from "./report.mjs";
import { PERSONAS, resolveRoster } from "./roundtable-personas.mjs";
import { atomicWriteJson, ensureDir, safeReadJson, withFileLock } from "./state-store.mjs";

export const EVENT_KINDS = Object.freeze([
  "idea",
  "finding",
  "question",
  "request",
  "intent",
  "candidate",
  "decision"
]);

export const CERTAINTY_LABELS = Object.freeze(["hypothesis", "draft", "observed"]);

const ROOM_ID_PATTERN = /^rt-[a-z0-9]+-[a-z0-9-]+$/;
const MAX_POST_BODY = 4000;
const MAX_POST_TITLE = 160;
const MAX_REFS = 16;
const MAX_MENTIONS = 8;

function nowIso() {
  return new Date().toISOString();
}

export function isValidRoomId(id) {
  return typeof id === "string" && id.length <= 128 && ROOM_ID_PATTERN.test(id);
}

export class ForumStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.roomsDir = path.join(this.dataDir, "roundtables");
    ensureDir(this.roomsDir);
  }

  roomDir(roomId) {
    if (!isValidRoomId(roomId)) {
      throw new Error(`Invalid roundtable roomId: "${roomId}"`);
    }
    return path.join(this.roomsDir, roomId);
  }

  roomMetaPath(roomId) {
    return path.join(this.roomDir(roomId), "room.json");
  }

  roomEventsPath(roomId) {
    return path.join(this.roomDir(roomId), "events.jsonl");
  }

  createRoom({ goal, cwd = null, intensity = "standard", roles = null, seats = null, title = null, conversation = null }) {
    if (typeof goal !== "string" || !goal.trim()) {
      throw new Error("Roundtable `goal` must be a non-empty string.");
    }

    const { intensity: resolvedIntensity, roster } = resolveRoster({ intensity, roles });
    const roomId = `rt-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
    const createdAt = nowIso();

    // Optional per-seat backend overrides (e.g. { critic: "codex", conjecturer: "antigravity" })
    const seatOverrides = seats && typeof seats === "object" ? seats : {};

    const members = roster.map(personaId => {
      const p = PERSONAS[personaId];
      const backend = seatOverrides[personaId] || this.defaultBackend || "codex";
      return {
        name: personaId,
        persona: personaId,
        title: p.title,
        label: p.label,
        role: p.role,
        effort: p.effort,
        backend, // provider or host-native seat
        jobIds: [],
        initialPostedAt: null,
        lastReadSeq: 0
      };
    });

    const room = {
      version: 1,
      roomId,
      title: title ? stripTerminalControl(title).slice(0, 140) : truncateText(goal.trim().split("\n")[0], 100),
      goal: stripTerminalControl(goal.trim()).slice(0, 10000),
      cwd: cwd ? path.resolve(cwd) : null,
      conversation: storedConversation(conversation),
      status: "open", // open | closed
      intensity: resolvedIntensity,
      members,
      nextSeq: 1,
      createdAt,
      updatedAt: createdAt,
      closedAt: null,
      closingDecisionSeq: null
    };

    ensureDir(this.roomDir(roomId));
    atomicWriteJson(this.roomMetaPath(roomId), room);
    fs.writeFileSync(this.roomEventsPath(roomId), "", { encoding: "utf8", mode: 0o600 });

    return room;
  }

  loadRoom(roomId) {
    if (!isValidRoomId(roomId)) return null;
    return safeReadJson(this.roomMetaPath(roomId), null);
  }

  saveRoom(room) {
    room.updatedAt = nowIso();
    atomicWriteJson(this.roomMetaPath(room.roomId), room);
    return room;
  }

  listRooms(cwd = null) {
    let entries;
    try {
      entries = fs.readdirSync(this.roomsDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const normCwd = cwd ? path.resolve(cwd) : null;
    const rooms = [];
    for (const ent of entries) {
      if (!ent.isDirectory() || !isValidRoomId(ent.name)) continue;
      const room = this.loadRoom(ent.name);
      if (!room) continue;
      if (normCwd && room.cwd && path.resolve(room.cwd) !== normCwd) continue;
      rooms.push(room);
    }

    rooms.sort((a, b) => {
      const openDiff = Number(b.status === "open") - Number(a.status === "open");
      if (openDiff !== 0) return openDiff;
      return String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt));
    });
    return rooms;
  }

  readAllPosts(roomId) {
    const file = this.roomEventsPath(roomId);
    let raw = "";
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      return [];
    }
    const posts = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && Number.isSafeInteger(parsed.seq)) {
          posts.push(parsed);
        }
      } catch {
        // skip malformed line
      }
    }
    posts.sort((a, b) => a.seq - b.seq);
    return posts;
  }

  /**
   * Room files are read-modify-written by every server process (one per Antigravity
   * client) and by worker seats, so changes to a room run under its lock. Reentrant,
   * so closeRoom can post its decision.
   */
  _withRoomLock(roomId, fn) {
    let dir = null;
    try {
      dir = this.roomDir(roomId);
    } catch {
      return fn(); // invalid id: let the method report it
    }
    if (!fs.existsSync(dir)) return fn(); // unknown room: nothing to protect
    return withFileLock(path.join(dir, "room.lock"), fn);
  }

  linkMemberJob(roomId, memberName, jobId) {
    return this._withRoomLock(roomId, () => this._linkMemberJob(roomId, memberName, jobId));
  }

  post(args) {
    return this._withRoomLock(args?.roomId, () => this._post(args));
  }

  read(args) {
    return this._withRoomLock(args?.roomId, () => this._read(args));
  }

  closeRoom(args) {
    return this._withRoomLock(args?.roomId, () => this._closeRoom(args));
  }

  _linkMemberJob(roomId, memberName, jobId) {
    const room = this.loadRoom(roomId);
    if (!room) throw new Error(`Roundtable room not found: ${roomId}`);
    const member = room.members.find(m => m.name === memberName);
    if (!member) {
      throw new Error(`Member "${memberName}" is not seated in room ${roomId}. Seated: ${room.members.map(m => m.name).join(", ")}.`);
    }
    if (!Array.isArray(member.jobIds)) member.jobIds = [];
    if (!member.jobIds.includes(jobId)) {
      member.jobIds.push(jobId);
    }
    this.saveRoom(room);
    return room;
  }

  /**
   * Append a forum post. Enforces:
   * - `decision` kind is strictly chair-only.
   * - First post by a member marks `initial: true` and unseals peer visibility for that member.
   */
  _post({
    roomId,
    authorKind = "chair", // "chair" | "member"
    authorName = "chair",
    kind,
    body,
    title = null,
    replyTo = null,
    thread = null,
    label = null,
    refs = [],
    mentions = []
  }) {
    const room = this.loadRoom(roomId);
    if (!room) throw new Error(`Roundtable room not found: ${roomId}`);
    if (room.status === "closed" && authorKind !== "chair") {
      throw new Error(`Roundtable ${roomId} is closed; members cannot post.`);
    }

    if (!EVENT_KINDS.includes(kind)) {
      throw new Error(`Invalid post kind "${kind}". Valid: ${EVENT_KINDS.join(", ")}.`);
    }
    if (kind === "decision" && authorKind !== "chair") {
      throw new Error("Only the chair may post `decision` entries.");
    }
    if (typeof body !== "string" || !body.trim()) {
      throw new Error("Post `body` must be non-empty.");
    }
    if (label != null && label !== "" && !CERTAINTY_LABELS.includes(label)) {
      throw new Error(`Invalid certainty label "${label}". Valid: ${CERTAINTY_LABELS.join(", ")}.`);
    }

    let member = null;
    if (authorKind === "member") {
      member = room.members.find(m => m.name === authorName);
      if (!member) {
        throw new Error(`Unknown roundtable member "${authorName}" in room ${roomId}.`);
      }
    }

    const existingPosts = this.readAllPosts(roomId);
    const seq = Math.max(room.nextSeq || 1, (existingPosts.at(-1)?.seq || 0) + 1);

    let resolvedReplyTo = null;
    let resolvedThread = seq;
    if (replyTo != null) {
      const parent = existingPosts.find(p => p.seq === Number(replyTo));
      if (!parent) {
        throw new Error(`replyTo post #${replyTo} does not exist in room ${roomId}.`);
      }
      // Sealed member cannot reply to peer posts before posting their first record
      if (member && !member.initialPostedAt && parent.author.kind === "member" && parent.author.name !== member.name) {
        throw new Error(`Member "${member.name}" must post their independent initial record before engaging with peer posts.`);
      }
      resolvedReplyTo = parent.seq;
      resolvedThread = parent.thread || parent.seq;
    } else if (thread != null) {
      const root = existingPosts.find(p => p.seq === Number(thread));
      if (!root) {
        throw new Error(`Thread #${thread} does not exist in room ${roomId}.`);
      }
      resolvedThread = root.thread || root.seq;
    }

    const isInitial = Boolean(member && !member.initialPostedAt);
    const at = nowIso();

    const cleanRefs = (Array.isArray(refs) ? refs : [])
      .map(r => stripTerminalControl(String(r)).trim().slice(0, 512))
      .filter(Boolean)
      .slice(0, MAX_REFS);

    const cleanMentions = (Array.isArray(mentions) ? mentions : [])
      .map(m => stripTerminalControl(String(m)).trim().replace(/^@/, "").slice(0, 64))
      .filter(Boolean)
      .slice(0, MAX_MENTIONS);

    const post = {
      seq,
      at,
      initial: isInitial,
      author: {
        kind: authorKind,
        name: authorKind === "chair" ? "chair" : member.name
      },
      kind,
      thread: resolvedThread,
      replyTo: resolvedReplyTo,
      title: title ? stripTerminalControl(String(title)).trim().slice(0, MAX_POST_TITLE) : null,
      body: stripTerminalControl(body.trim()).slice(0, MAX_POST_BODY),
      label: label || null,
      refs: cleanRefs,
      mentions: cleanMentions
    };

    fs.appendFileSync(this.roomEventsPath(roomId), `${JSON.stringify(post)}\n`, { encoding: "utf8", mode: 0o600 });

    room.nextSeq = seq + 1;
    if (member && isInitial) {
      member.initialPostedAt = at;
    }
    this.saveRoom(room);

    return { room, post };
  }

  /**
   * Read forum posts with sealed-opening-round visibility enforcement:
   * - Chair sees all posts.
   * - A member who has NOT posted their initial record only sees chair posts & their own posts.
   * - Once a member posts their initial record, all peer posts unseal.
   */
  _read({ roomId, viewerKind = "chair", viewerName = "chair", after = 0, thread = null, kind = null, limit = 50 }) {
    const room = this.loadRoom(roomId);
    if (!room) throw new Error(`Roundtable room not found: ${roomId}`);

    const allPosts = this.readAllPosts(roomId);
    let sealed = false;
    let member = null;

    if (viewerKind === "member") {
      member = room.members.find(m => m.name === viewerName);
      if (!member) throw new Error(`Unknown roundtable member "${viewerName}" in room ${roomId}.`);
      sealed = !member.initialPostedAt;
    }

    let visible = allPosts.filter(p => {
      if (sealed && p.author.kind === "member" && p.author.name !== member.name) {
        return false;
      }
      if (after && p.seq <= after) return false;
      if (thread && p.thread !== Number(thread)) return false;
      if (kind && p.kind !== kind) return false;
      return true;
    });

    const totalVisible = visible.length;
    const cappedLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    if (visible.length > cappedLimit) {
      visible = visible.slice(-cappedLimit);
    }

    if (member && visible.length > 0) {
      const maxSeq = visible.at(-1).seq;
      if (maxSeq > (member.lastReadSeq || 0)) {
        member.lastReadSeq = maxSeq;
        this.saveRoom(room);
      }
    }

    const hiddenPeerCount = sealed
      ? allPosts.filter(p => p.author.kind === "member" && p.author.name !== member.name).length
      : 0;

    return {
      room,
      sealed,
      hiddenPeerCount,
      totalPosts: allPosts.length,
      totalVisible,
      posts: visible
    };
  }

  _closeRoom({ roomId, candidate = null, decisionBody = null, decisionTitle = null, refs = [] }) {
    const room = this.loadRoom(roomId);
    if (!room) throw new Error(`Roundtable room not found: ${roomId}`);

    if (candidate != null) {
      const posts = this.readAllPosts(roomId);
      const pick = posts.find(p => p.seq === candidate && p.kind === "candidate" && p.author.kind === "member");
      if (!pick || !posts.some(p => p.kind === "finding" && p.author.kind === "member" &&
          p.author.name !== pick.author.name && p.seq > candidate && (p.replyTo === candidate || p.thread === candidate))) {
        throw new Error("Acceptance requires a candidate and a subsequent finding from another member.");
      }
      if (!decisionBody?.trim()) throw new Error("Include the evidence for the chair's decision.");
      refs = [`candidate #${candidate}`, ...refs];
    }
    let decisionPost = null;
    if (decisionBody && decisionBody.trim()) {
      const res = this.post({
        roomId,
        authorKind: "chair",
        authorName: "chair",
        kind: "decision",
        title: decisionTitle || "Closing decision",
        body: decisionBody,
        refs
      });
      decisionPost = res.post;
    }

    const updated = this.loadRoom(roomId);
    updated.status = "closed";
    if (candidate != null) updated.acceptedCandidate = candidate;
    updated.closedAt = nowIso();
    if (decisionPost) {
      updated.closingDecisionSeq = decisionPost.seq;
    }
    this.saveRoom(updated);
    return { room: updated, decisionPost };
  }

  /**
   * Build rich room view for the Codex Live MCP App (includes timeline timestamps,
   * all posts, member statuses, and aggregated token counts from linked jobs).
   */
  getLiveRooms(jobsById, rooms = this.listRooms(), scopedRooms = []) {
    const visible = new Set([...rooms.slice(0, 12), ...scopedRooms]);
    return Array.from(visible, room => {
      const posts = this.readAllPosts(room.roomId);
      let totalTokens = 0;
      let activeSeats = 0;
      const members = room.members.map(m => {
        let memberTokens = 0;
        let latestStatus = "idle";
        let latestJobId = null;
        for (const jid of m.jobIds || []) {
          const j = jobsById.get(jid);
          if (!j) continue;
          if (typeof j.usage?.totalTokens === "number") {
            memberTokens += j.usage.totalTokens;
          }
          latestStatus = j.status;
          latestJobId = j.id;
        }
        if (latestStatus === "running" || latestStatus === "queued" || latestStatus === "needs_answer") {
          activeSeats++;
        }
        totalTokens += memberTokens;
        return {
          ...m,
          tokens: memberTokens,
          status: latestStatus,
          latestJobId
        };
      });

      const timeline = posts.map(p => ({
        seq: p.seq,
        at: p.at,
        kind: p.kind,
        isDecision: p.author.kind === "chair" && p.kind === "decision"
      }));

      return {
        roomId: room.roomId,
        title: room.title,
        goal: room.goal,
        cwd: room.cwd,
        conversation: room.conversation ?? null,
        status: room.status,
        intensity: room.intensity,
        createdAt: room.createdAt,
        updatedAt: room.updatedAt,
        closedAt: room.closedAt,
        postCount: posts.length,
        activeSeats,
        totalTokens,
        members,
        timeline,
        posts: posts.slice(-150)
      };
    });
  }
}

export function formatForumReadText(result) {
  const { room, sealed, hiddenPeerCount, posts } = result;
  const lines = [
    `**Roundtable \`${room.roomId}\`** [${room.status} · ${room.intensity}] — ${room.title}`,
    `Seats: ${room.members.map(m => `${m.name}${m.initialPostedAt ? " ✓" : " (sealed)"}`).join(" · ")}`
  ];
  if (sealed) {
    lines.push(
      `> **Sealed opening round**: ${hiddenPeerCount} peer post(s) are hidden until you submit your independent initial record via \`forum_post\`.`
    );
  }
  if (posts.length === 0) {
    lines.push("", "No visible posts yet.");
    return lines.join("\n");
  }
  lines.push("");
  for (const p of posts) {
    const mentions = p.mentions?.length ? ` → @${p.mentions.join(" @")}` : "";
    const reply = p.replyTo ? ` ↳ #${p.replyTo}` : "";
    const init = p.initial ? " [first record]" : "";
    const lbl = p.label ? ` (${p.label})` : "";
    const title = p.title ? ` — **${p.title}**` : "";
    lines.push(`**#${p.seq}** \`${p.kind}\` **${p.author.name}**${mentions}${reply}${init}${lbl}${title}`);
    lines.push(p.body);
    if (p.refs?.length) {
      lines.push(`_refs:_ ${p.refs.map(r => `\`${r}\``).join(", ")}`);
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}
