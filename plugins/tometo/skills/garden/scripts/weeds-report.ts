// What every weeds command reports on stderr besides its own result: why it stopped, the event files the log skipped,
// and a sync's reason and notes.
import type { Io } from './cli.ts';
import { escapeUnprintable } from './log-fields.ts';
import type { GardenEvent } from './log.ts';
import type { Replica } from './store-log.ts';
import type { SyncOptions, SyncResult } from './store-sync.ts';

/** The sync options a test may set: how a sync waits between tries, and its time limit. */
export type SyncSeams = Pick<SyncOptions, 'wait' | 'timeoutMs'>;

/** Prints `weeds <command>: <line>` on stderr and returns `exit`: 2 for a usage problem, 1 for a refusal. */
export function refuse(io: Io, command: string, line: string, exit: 1 | 2): number {
  io.err(`weeds ${command}: ${line}\n`);

  return exit;
}

/** The replica's events, after naming each event file it skipped. */
export function eventsReportingSkipped(io: Io, replica: Replica): readonly GardenEvent[] {
  replica.skipped.forEach(({ path, why }) => {
    io.err(`weeds: skipped ${escapeUnprintable(path)}: ${escapeUnprintable(why)}\n`);
  });

  return replica.events;
}

export function reportShared(io: Io, command: string, shared: SyncResult): void {
  if (shared.reason !== undefined) {
    io.err(`weeds ${command}: ${escapeUnprintable(shared.reason)}\n`);
  }

  reportSyncNotes(io, command, shared);
}

export function reportSyncNotes(io: Io, command: string, result: SyncResult): void {
  result.notes.forEach((note) => {
    io.err(`weeds ${command}: ${note}\n`);
  });
}
