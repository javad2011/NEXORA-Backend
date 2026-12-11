import { badRequest } from '../../shared/errors.js';

/**
 * File-management actions for the remote Termux terminal.
 *
 * The server builds the shell command from checked inputs, so the website never
 * sends a raw path or URL into the Termux shell. Every path is absolute and must
 * stay inside a directory the owner can normally reach from Termux. HTTPS is the
 * only accepted download scheme.
 */
export const TERMINAL_ACTIONS = ['list', 'mkdir', 'copy', 'move', 'download'] as const;
export type TerminalAction = (typeof TERMINAL_ACTIONS)[number];

/** Directories the owner can use. /sdcard paths need `termux-setup-storage` once. */
export const ALLOWED_ROOTS = [
  '/sdcard/Download',
  '/sdcard/Pictures',
  '/sdcard/DCIM',
  '/sdcard/Documents',
  '/data/data/com.termux/files/home',
] as const;

const SAFE_FILENAME = /^[A-Za-z0-9._ -]{1,120}$/u;

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function normalizePath(raw: string, label: string): string {
  const value = raw.trim();
  if (value.length === 0) {
    throw badRequest('invalid_path', `${label} is empty`);
  }
  if (value.length > 400) {
    throw badRequest('invalid_path', `${label} is longer than 400 characters`);
  }
  if (value.indexOf('\u0000') >= 0 || value.includes('\n') || value.includes('\r')) {
    throw badRequest('invalid_path', `${label} contains a control character`);
  }
  if (!value.startsWith('/')) {
    throw badRequest('invalid_path', `${label} must be an absolute path, for example /sdcard/Download`);
  }
  const parts = value.split('/').filter((part) => part.length > 0);
  if (parts.some((part) => part === '.' || part === '..')) {
    throw badRequest('invalid_path', `${label} must not contain . or .. segments`);
  }
  const normalized = '/' + parts.join('/');
  const allowed = ALLOWED_ROOTS.some((root) => normalized === root || normalized.startsWith(root + '/'));
  if (!allowed) {
    throw badRequest(
      'path_not_allowed',
      `${label} must be inside one of: ${ALLOWED_ROOTS.join(', ')}`,
    );
  }
  return normalized;
}

export function normalizeDownloadUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw badRequest('invalid_url', 'The download URL is not a valid URL');
  }
  if (url.protocol !== 'https:') {
    throw badRequest('invalid_url', 'The download URL must start with https://');
  }
  if (url.username || url.password) {
    throw badRequest('invalid_url', 'The download URL must not contain a username or password');
  }
  if (url.href.length > 2000) {
    throw badRequest('invalid_url', 'The download URL is too long');
  }
  return url.href;
}

export function filenameFromUrl(url: string): string {
  let name = '';
  try {
    name = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
  } catch {
    name = '';
  }
  name = name.replace(/[^A-Za-z0-9._ -]/gu, '_').trim();
  if (name.length === 0 || name === '.' || name === '..') {
    name = `download-${Date.now()}.bin`;
  }
  return name.slice(0, 120);
}

export interface TerminalActionInput {
  action: string;
  path?: string;
  from?: string;
  to?: string;
  directory?: string;
  url?: string;
  filename?: string;
}

export interface BuiltTerminalAction {
  action: TerminalAction;
  command: string;
  label: string;
  destination: string | null;
}

export function buildTerminalAction(input: TerminalActionInput): BuiltTerminalAction {
  switch (input.action) {
    case 'list': {
      const path = normalizePath(input.path ?? '', 'Path');
      return {
        action: 'list',
        label: `List ${path}`,
        command: `ls -la -- ${shellQuote(path)}`,
        destination: null,
      };
    }
    case 'mkdir': {
      const path = normalizePath(input.path ?? '', 'Folder');
      return {
        action: 'mkdir',
        label: `Create folder ${path}`,
        command: `mkdir -p -- ${shellQuote(path)} && ls -ld -- ${shellQuote(path)}`,
        destination: null,
      };
    }
    case 'copy': {
      const from = normalizePath(input.from ?? '', 'Source path');
      const to = normalizePath(input.to ?? '', 'Destination path');
      return {
        action: 'copy',
        label: `Copy ${from} -> ${to}`,
        command: `cp -a -- ${shellQuote(from)} ${shellQuote(to)} && ls -ld -- ${shellQuote(to)}`,
        destination: null,
      };
    }
    case 'move': {
      const from = normalizePath(input.from ?? '', 'Source path');
      const to = normalizePath(input.to ?? '', 'Destination path');
      return {
        action: 'move',
        label: `Move ${from} -> ${to}`,
        command: `mv -f -- ${shellQuote(from)} ${shellQuote(to)} && ls -ld -- ${shellQuote(to)}`,
        destination: null,
      };
    }
    case 'download': {
      const url = normalizeDownloadUrl(input.url ?? '');
      const directory = normalizePath(input.directory ?? '', 'Download folder');
      const requested = (input.filename ?? '').trim();
      if (requested.length > 0 && !SAFE_FILENAME.test(requested)) {
        throw badRequest('invalid_filename', 'The file name may contain only letters, digits, dot, dash, underscore and spaces');
      }
      const filename = requested.length > 0 ? requested : filenameFromUrl(url);
      const destination = `${directory === '/' ? '' : directory}/${filename}`;
      const command = [
        'set -e',
        `dest_dir=${shellQuote(directory)}`,
        'mkdir -p -- "$dest_dir"',
        `part="$dest_dir"/${shellQuote(filename)}.part`,
        `curl -fL --retry 2 --connect-timeout 20 --max-time 1800 -o "$part" -- ${shellQuote(url)}`,
        `mv -f -- "$part" ${shellQuote(destination)}`,
        `stat -c 'saved=%n bytes=%s' -- ${shellQuote(destination)}`,
      ].join('\n');
      return { action: 'download', label: `Download ${filename}`, command, destination };
    }
    default:
      throw badRequest('invalid_action', `Unknown terminal action: ${input.action}`);
  }
}
