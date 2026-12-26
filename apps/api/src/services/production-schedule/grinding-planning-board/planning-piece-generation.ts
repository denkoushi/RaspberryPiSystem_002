import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { logger } from '../../../lib/logger.js';
import { prisma } from '../../../lib/prisma.js';
import {
  decodeSessakuPieceGeneration, readSessakuPieceGeneration, readSessakuPieceGenerationByLane,
  type PieceIndex, type SessakuPieceGenerationScope
} from '../sessaku-pieces/piece-generation.js';
import { readSourceDelta } from './planning-source-delta.js';
import { covers, REUSABLE_PLANNING_PAYLOAD_TTL_MS, trimLoadSeiban } from './planning-cache-snapshot.js';

type Item = { tuple: PieceIndex['sets'][number]; text: string; sortKey: Buffer };
type Lane = { sets: Item[]; links: PieceIndex['links'] };
type Entry = { snapshot: string; expires: number; lanes: Map<string, Lane> };
let entry: Entry | undefined;

export function clearPlanningPieceGenerationForTests() {
  entry = undefined;
}

async function load(client: Prisma.TransactionClient, fseibans: string[], lanes: Entry['lanes']) {
  if (!fseibans.length) return;
  for (const f of fseibans) lanes.set(f, { sets: [], links: [] });
  const rows = await readSessakuPieceGenerationByLane(client, fseibans);
  const items = new Map<string, Item>();
  for (const { lane, parent, text } of rows) {
    const { id, version, fseiban, fhincd, fsigencd, fkojun, productNo } = decodeSessakuPieceGeneration(text);
    let item = items.get(id);
    if (!item) {
      item = { tuple: [id, version, fseiban, fhincd, fsigencd, fkojun, productNo], text, sortKey: Buffer.from(id) };
      items.set(id, item);
    }
    const group = lanes.get(lane)!;
    group.sets.push(item);
    if (parent !== null) group.links.push([parent, id]);
  }
}

function assemble(lanes: Entry['lanes'], requested: Set<string>, collect?: (index: PieceIndex) => void) {
  const items = new Map<string, Item>();
  const links: PieceIndex['links'] = [];
  for (const f of requested) {
    const lane = lanes.get(f)!;
    for (const item of lane.sets) items.set(item.tuple[0], item);
    for (const link of lane.links) links.push(link);
  }
  const ordered = [...items.values()].sort((a, b) => a.sortKey.compare(b.sortKey));
  collect?.({ sets: ordered.map(item => item.tuple), links });
  return createHash('md5').update(ordered.map(item => item.text).join(',')).digest('hex');
}

export async function planningPieceGeneration(client: Prisma.TransactionClient, scope?: SessakuPieceGenerationScope,
  // Only readAsOf (REPEATABLE READ) may supply a snapshot for cache reuse.
  snapshot?: string, collect?: (index: PieceIndex) => void) {
  if (!snapshot || !scope || client === prisma) return readSessakuPieceGeneration(client, scope, collect);
  const cached = entry;
  const now = Date.now();
  const requested = new Set(scope.fseibans);
  const delta = cached && await readSourceDelta(client, cached.snapshot, 'none', {
    tables: ['ProductionScheduleSessakuPieceSet', 'ProductionScheduleSessakuPiece', 'CsvDashboardRow'],
    preserveWhitespace: true
  });
  const lanes = new Map(delta && cached ? cached.lanes : []);
  if (delta?.changed.size) {
    const changed = (f: string) => delta.changed.has(trimLoadSeiban(f));
    for (const [f, lane] of lanes) {
      if (changed(f) || lane.sets.some(item => changed(item.tuple[2]))) lanes.delete(f);
    }
  }
  const expired = cached && now >= cached.expires;
  const next = expired ? new Map<string, Lane>() : lanes;
  await load(client, [...requested].filter(f => !next.has(f)), next);
  if (expired && [...requested].some(f => {
    const old = lanes.get(f);
    return old && (JSON.stringify(old.links) !== JSON.stringify(next.get(f)!.links) ||
      JSON.stringify(old.sets.map(i => i.text)) !== JSON.stringify(next.get(f)!.sets.map(i => i.text)));
  })) logger.warn({ seibanCount: requested.size }, 'Planning piece index mismatch');
  if (entry === cached && (!cached || covers(snapshot, cached.snapshot))) {
    const expires = cached && delta && !expired ? cached.expires : now + REUSABLE_PLANNING_PAYLOAD_TTL_MS;
    entry = { snapshot, expires, lanes: next };
  }
  return assemble(next, requested, collect);
}
