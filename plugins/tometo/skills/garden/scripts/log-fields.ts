// The shapes the garden's values take: git object ids (of commits, trees and blobs), class ids, sources, bed names,
// layers, stamped times and printable text. The event schemas hold an event's fields to them, and the other scripts
// hold what they read or are given to them. Neither needs the events or the replay for that, and these change less
// often than the log does. It also escapes the text it would not print, and turns a failed schema parse into one
// message: the first reason the schema gives, and tells a JSON record from the other values JSON holds.
import type { z } from 'zod';
import { bedBy } from './garden-names.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const objectIdPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const classId = '[a-z0-9][a-z0-9-]*';

export const classPattern = new RegExp(`^${classId}$`);

export const sourcePattern = /^[a-z][a-z-]*:\S/;

export const bedPattern = new RegExp(`^${bedBy(`(${classId})`, '([0-9a-f]{4,64})')}$`);

const controlsAndLineBreaks = String.raw`\p{Cc}\p{Zl}\p{Zp}`;
const bidiControls = String.raw`\u{61c}\u{200e}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}`;
export const unprintablePattern = new RegExp(`[${controlsAndLineBreaks}${bidiControls}]`, 'u');

const everyUnprintable = new RegExp(unprintablePattern.source, 'gu');

export function escapeUnprintable(text: string): string {
  return text.replace(everyUnprintable, (character) => `\\u{${character.charCodeAt(0).toString(16)}}`);
}

/** Whether text holds part whole: with no character partCharacter matches right before or after it. */
export function holdsWhole(text: string, part: string, partCharacter: RegExp): boolean {
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) {
    if (!partCharacter.test(text.charAt(at - 1)) && !partCharacter.test(text.charAt(at + part.length))) {
      return true;
    }
  }

  return false;
}

/** Orders text by code unit, as Array.prototype.sort does, so every clone sorts alike whatever its locale. */
export function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The file a weed sits in: its `--where` without the `:<line>` at its end. */
export function placeOf(where: string): string {
  return where.replace(/:\d+$/, '');
}

export function hasText(text: string): boolean {
  return text.trim() !== '';
}

// Number() also reads hex, exponents and padding.
export function wholeNumber(text: string): number {
  return /^\d+$/.test(text) ? Number(text) : Number.NaN;
}

const strongestLayer = 1;
const layerCount = 6;

export function isLayer(layer: number): boolean {
  return Number.isInteger(layer) && layer >= strongestLayer && layer <= layerCount;
}

export function isStampedTime(text: string): boolean {
  const time = Date.parse(text);

  return /^\d{4}-/.test(text) && !Number.isNaN(time) && new Date(time).toISOString() === text;
}

export function firstReason(error: z.ZodError): string {
  // Stryker disable next-line OptionalChaining,LogicalOperator: a failed parse has at least one issue
  return error.issues[0]?.message ?? error.message;
}
