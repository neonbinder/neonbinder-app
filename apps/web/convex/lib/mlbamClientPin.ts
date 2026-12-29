/**
 * NEO-676, invariant 4: the walk-and-match behind `mlbamId.invariantPin.test.ts`.
 * NEO-771 widened it from the MLB id to every outside-source id slot and the
 * table that holds the player ones. Not a bare "nflverse": the data credit and
 * the "nflverse:" label are client text. NEO-772 added the CFBD slots by name,
 * not a bare "cfbd": the "CFBD:" label and the data credit are client text too.
 * NEO-834 added the six ESPN basketball slots (player, coach, team) by name,
 * never a bare "espn", "hoopr" or "wehoop": those are client copy.
 * NEO-835 added the five ESPN college basketball slots the same way, never
 * "hooprCollege": the source keys are in client code.
 * NEO-907 added the three NHL slots by name, never a bare "nhl": the source key
 * and its "NHL" label are client text.
 *
 * Pure (the file system is injected) so the pin can be shown to FAIL on a
 * planted file as well as pass on the real tree; a pin that has never been seen
 * to flag anything proves nothing. May not import `node:*`: this directory is
 * bundled by Convex.
 */

/** Just enough of a file system to walk a tree and read a file. */
export type PinFs = {
  /** Names directly inside `dir`. */
  readdir: (dir: string) => string[];
  isDirectory: (path: string) => boolean;
  readFile: (path: string) => string;
  join: (dir: string, name: string) => string;
};

const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs)$/;

/** Every source file under `dir`, skipping `node_modules`. */
export function walkSourceFiles(fs: PinFs, dir: string, out: string[] = []): string[] {
  for (const name of fs.readdir(dir)) {
    if (name === "node_modules") continue;
    const full = fs.join(dir, name);
    if (fs.isDirectory(full)) walkSourceFiles(fs, full, out);
    else if (SOURCE_FILE.test(name)) out.push(full);
  }
  return out;
}

/** The names no client file may carry, in any case: every source id slot and its table. */
export const SOURCE_ID_NAMES =
  /mlbam|gsisId|espnAthleteId|nflverseCoach|nflverseTeam|cfbdAthleteId|cfbdCoachId|cfbdTeamId|npbPlayerId|npbTeamCode|espnNbaAthleteId|espnWnbaAthleteId|espnNbaCoachId|espnWnbaCoachId|espnNbaTeamId|espnWnbaTeamId|espnMcbbAthleteId|espnWcbbAthleteId|espnMcbbCoachId|espnWcbbCoachId|espnCollegeBasketballTeamId|nhlPlayerId|nhlCoachId|nhlTeamId|espnSoccerAthleteId|espnWomensSoccerAthleteId|espnSoccerTeamId|cflPlayerId|cflTeamId|playerSourceIds/i;

/** The files among `files` that name a source id (MLB's or another's), in any case. */
export function filesNamingMlbam(fs: PinFs, files: ReadonlyArray<string>): string[] {
  return files.filter((f) => SOURCE_ID_NAMES.test(fs.readFile(f)));
}

/** Walk every dir and return the files that name a source id, plus how many were scanned. */
export function scanForMlbam(
  fs: PinFs,
  dirs: ReadonlyArray<string>,
): { scanned: number; hits: string[] } {
  const files = dirs.flatMap((d) => walkSourceFiles(fs, d));
  return { scanned: files.length, hits: filesNamingMlbam(fs, files) };
}
