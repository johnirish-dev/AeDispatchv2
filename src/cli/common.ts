// What the commands share: the settings, the database brought up to date, options and a hidden password prompt.

import "dotenv/config";
import { createInterface } from "node:readline";
import { openDatabase } from "../db/connection";
import type { Db } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { loadBarangays, syncBarangays } from "../registry/barangays";

export function database(): Db {
  const db = openDatabase();
  runMigrations(db);
  syncBarangays(db, loadBarangays());
  return db;
}

/** `["add", "--town", "Daraga"]` -> action "add", options { town: "Daraga" }. */
export function parseArgs(argv: string[]): { action: string; target: string; options: Record<string, string> } {
  const words: string[] = [];
  const options: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) options[argv[i].slice(2)] = argv[++i] ?? "";
    else words.push(argv[i]);
  }
  return { action: words[0] ?? "", target: words[1] ?? "", options };
}

/** Asks twice without showing what is typed. A password is never taken as an argument, so it stays out of the shell history. */
export async function askNewPassword(): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true });
  let hidden = false;
  const raw = lines as unknown as { _writeToOutput(text: string): void };
  const write = raw._writeToOutput.bind(lines);
  raw._writeToOutput = (text) => {
    if (!hidden) write(text);
  };
  const reader = lines[Symbol.asyncIterator]();
  const ask = async (prompt: string) => {
    process.stdout.write(prompt);
    hidden = true;
    const next = await reader.next();
    hidden = false;
    process.stdout.write("\n");
    return next.done ? "" : String(next.value);
  };
  try {
    const first = await ask("New password: ");
    if ((await ask("Type it again: ")) !== first) throw new Error("The two passwords differ. Nothing was changed.");
    return first;
  } finally {
    lines.close();
  }
}

export function run(main: () => Promise<void> | void): void {
  Promise.resolve()
    .then(main)
    .catch((err: Error) => {
      console.error(err.message);
      process.exitCode = 1;
    });
}
