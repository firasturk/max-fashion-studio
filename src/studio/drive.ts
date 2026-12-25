/** What the studio knows about the connected Google Drive folder. */
interface Guess {
  skill: string | null;
  confidence: "high" | "low" | "none";
  why: string;
  options: string[];
}
export interface Folder {
  id: string;
  name: string;
  path: string;
  /** Photos that will be generated: the first two views of every product. 0 until counted. */
  files: number;
  products: number;
  /** Photos somebody gave a choice of their own (a skill, added, or left out). */
  choices: number;
  /** What the client's tracker says about this folder; null when it is not listed there. */
  tracker: {
    state: "delivered" | "working";
    line: string;
    sent: string;
    upload: string;
    published: string;
  } | null;
  thumbs: string[];
  state: "waiting" | "importing" | "imported" | "failed" | "skipped" | "gone";
  batch: string | null;
  imported: number;
  skipped: number;
  error: string | null;
  guess: Guess;
}
export interface DriveState {
  /** The Google account signed in for Drive. */
  account: string | null;
  /** Whether the Client ID and secret (step 1) are saved. */
  client: boolean;
  /** Project number of that client: where the Drive API is switched on. */
  project: string | null;
  /** The address Google sends the sign-in back to; it goes on the OAuth client. */
  redirect: string;
  api: "on" | "off" | "unknown";
  inbox: { id: string; name: string } | null;
  lastSync: number;
  error: string | null;
  folders: Folder[];
  /** Folders somebody skipped; they can be brought back. */
  skipped: number;
  pricePerImage: number;
}
