import { lazyScreen } from "@/lib/lazy";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Download,
  FolderOpen,
  KeyRound,
  LoaderCircle,
  LogOut,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { del, get, post, postForm } from "@/api";
import { useTheme } from "@/theme";
import { loadLastBatch, loadSavedConfig, saveConfig, saveLastBatch } from "./persist";
import { makeReference } from "@/lib/image";
import { folderCount, isCampaignShot } from "@shared/paths";
import {
  folderShots,
  pickKey,
  picksReferences,
  usesDetailPhotos,
  type RefPicks,
} from "@shared/references";
import { useDetailSort } from "./useDetailSort";
import { buildZips, convertImage, saveBlob, saveZips, type ZipEntry, fitImage } from "@/lib/zip";
import { setTrackContext, track } from "@/lib/track";
import {
  DEFAULT_PROMPT,
  exportsOriginals,
  type Config,
  isSkillCampaign,
  usesProductSets,
  cardsPerSource,
  usesBuilder,
  isBaby,
  isFootwear,
  usesFlatLays,
  type BabyGender,
} from "@shared/config";
import { costsShown, estimateCost, formatUsd } from "@shared/pricing";
import {
  numberOutputs,
  outputExt,
  outputName,
  productKey,
  safeArchiveName,
  stemKey,
} from "@shared/naming";
import type {
  QA,
  LookInfo,
  Batch,
  EngineModel,
  ModeOverride,
  MoodBoardInfo,
  Preset,
  SkillInfo,
  StateResponse,
  Task,
  User,
} from "@shared/types";
const AdminView = lazyScreen(() => import("./AdminView"));
import {
  babySourceName,
  expectedImages,
  isNotFlatLay,
  outfitKey,
  packResultName,
  placePicked,
} from "@shared/baby";
import {
  arrangeShoes,
  footResultName,
  matchShoesEdit,
  needsMatch,
  parsePicks,
  photoGrouping,
} from "@shared/footwear";
import FootwearMatch from "./FootwearMatch";
import { useBabySort } from "./useBabySort";
import { useShoeSort } from "./useShoeSort";
import type { PickedFile } from "@/lib/files";
const PipelinePage = lazyScreen(() => import("./PipelinePage"));
const SkillsPage = lazyScreen(() => import("./SkillsPage"));
const TrackerPage = lazyScreen(() => import("./TrackerPage"));
const ModelsPage = lazyScreen(() => import("./ModelsPage"));
const SecurityPage = lazyScreen(() => import("./SecurityPage"));
const VideoPage = lazyScreen(() => import("./VideoPage"));
const AskPalette = lazyScreen(() => import("./AskPalette"));
import DriveStrip from "./DriveStrip";
const VideoDialog = lazyScreen(() => import("./VideoDialog"));
import { ACCEPTED_TYPES, MAX_UPLOAD_BYTES } from "./constants";
import { useBatch } from "./useBatch";
import ModeCards, { applyModeOverrides } from "./ModeCards";
import BootScreen from "./BootScreen";
import { MODES, isFinished, type ModeInfo } from "./constants";
import CreativePanel from "./CreativePanel";
import SourcesTab, { type Pending } from "./SourcesTab";
import ResultsTab from "./ResultsTab";
import AssistantPage from "./AssistantPage";
const ReviewDialog = lazyScreen(() => import("./ReviewDialog"));
import type { EngineInfo } from "./ConnectionDialog";
const ConnectionDialog = lazyScreen(() => import("./ConnectionDialog"));

/** The format a download is encoded in: null keeps the engine's file untouched. */
function syncedAgo(ms: number): string {
  if (!ms) return "not yet";
  const m = Math.round((Date.now() - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
}

function exportFormat(c: Config): "jpg" | "webp" | null {
  if (c.output === "jpg" || c.output === "webp") return c.output;
  return c.outputSize !== "quality" ? "jpg" : null;
}

export default function Studio({ user, onSignedOut }: { user: User; onSignedOut: () => void }) {
  const [config, setConfig] = useState<Config>(loadSavedConfig);
  // Remember the settings and the open batch in this browser so a refresh lands where you left off.
  useEffect(() => saveConfig(config), [config]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [engine, setEngine] = useState<EngineInfo>({
    model: "",
    configured: false,
    source: "none",
    openai: "none",
    google: "none",
    fal: "none",
    review: false,
  });
  const [tab, setTab] = useState("sources");
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportDone, setExportDone] = useState<[number, number] | null>(null);
  const [acting, setActing] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Task | null>(null);
  const [batchName, setBatchName] = useState("");
  const [selection, setSelection] = useState<Set<string>>(new Set());
  /** Connection settings: closed, open, or open on the Drive tab. */
  const [connection, setConnection] = useState<boolean | "drive">(false);
  const [theme, toggleTheme] = useTheme();
  const [page, setPage] = useState<
    | "studio"
    | "running"
    | "delivered"
    | "skills"
    | "models"
    | "security"
    | "tracker"
    | "video"
    | "admin"
    | "chat"
  >("studio");
  /** The approach open on the Skills page. */
  const [skillOpen, setSkillOpen] = useState<ModeInfo["id"] | null>(null);
  const [drive, setDrive] = useState<{
    connected: boolean;
    lastSync: number;
    error: boolean;
  } | null>(null);
  /** Counts up when the Drive connection may have changed, so the page reads it again. */
  const [driveChanged, setDriveChanged] = useState(0);
  const [inboxCount, setInboxCount] = useState(0);
  const [ask, setAsk] = useState(false);
  const [askSeed, setAskSeed] = useState("");
  // "/" opens Ask the studio from anywhere, unless the person is typing.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (
        e.key !== "/" ||
        e.metaKey ||
        e.ctrlKey ||
        t.matches?.("input,textarea,select,[contenteditable]")
      )
        return;
      e.preventDefault();
      setAsk(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const [video, setVideo] = useState({ connected: false, open: 0 });
  // Coming back from a sign-in (Higgsfield for video, Google for Drive): say how it went.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const outcome = query.get("video");
    const drive = query.get("drive");
    if (!outcome && !drive) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (drive) {
      setConnection("drive");
      if (drive === "connected") toast.success("Signed in to Google Drive.");
      else toast.error("The Google sign-in did not complete. Try again.");
      return;
    }
    setPage("video");
    if (outcome === "connected") toast.success("Higgsfield connected. Clips can be rendered now.");
    else toast.error("The Higgsfield sign-in did not complete. Try again.");
  }, []);
  // The rail: folders waiting in Drive, and how the connections are doing.
  useEffect(() => {
    const load = () =>
      get<{
        inbox: number;
        drive?: { connected: boolean; lastSync: number; error: boolean };
        video?: { connected: boolean; open: number };
      }>("/api/studio/counts")
        .then((c) => {
          setInboxCount(c.inbox);
          setDrive(c.drive ?? null);
          setVideo(c.video ?? { connected: false, open: 0 });
        })
        .catch(() => {});
    load();
    const t = window.setInterval(load, 60_000);
    return () => window.clearInterval(t);
  }, [driveChanged]);
  const onVideoCount = useCallback(
    (open: number, connected: boolean) => setVideo({ open, connected }),
    [],
  );
  /** The image the user opened last: what "this image" means in the chat. */
  const [lastTask, setLastTask] = useState<Task | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [looks, setLooks] = useState<LookInfo[]>([]);
  const loadLooks = useCallback(async () => {
    try {
      setLooks((await get<{ looks: LookInfo[] }>("/api/studio/looks")).looks);
    } catch {
      setLooks([]);
    }
  }, []);
  const [spendThreshold, setSpendThreshold] = useState(20);
  const [zaidDirection, setZaidDirection] = useState("");
  const [moodBoard, setMoodBoard] = useState<MoodBoardInfo | null>(null);
  const [modeOverrides, setModeOverrides] = useState<Record<string, ModeOverride>>({});
  // Boot screen: wait for the first state load (or a timeout).
  const [stateReady, setStateReady] = useState(false);
  const [bootTimedOut, setBootTimedOut] = useState(false);
  const booted = bootTimedOut || stateReady;
  useEffect(() => {
    const t = setTimeout(() => setBootTimedOut(true), 7000);
    return () => clearTimeout(t);
  }, []);
  const [models, setModels] = useState<EngineModel[]>([]);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Config | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const { batch, sources, tasks, active, open, close, action, remove } = useBatch();
  /** A batch being put together from files on this computer, before it is saved. */
  const [creating, setCreating] = useState(true);
  /** Opens the folder picker of the upload box from the strip on top. */
  const folderPicker = useRef<(() => void) | null>(null);
  /** Finished images about to be turned into clips. */
  const [clips, setClips] = useState<Task[] | null>(null);

  const loadState = useCallback(async () => {
    try {
      const d = await get<StateResponse>("/api/studio/state");
      setBatches(d.batches);
      setEngine(d.engine);
      setSpendThreshold(d.spendThreshold ?? 20);
      setZaidDirection(d.zaidDirection ?? "");
      if (d.moodBoard) setMoodBoard(d.moodBoard);
      const ov = d.modes ?? {};
      setModeOverrides(ov);
      // A hidden approach must not stay selected for new batches.
      setConfig((c) => {
        if (!ov[c.mode]?.hidden) return c;
        const firstVisible = MODES.find((m) => !ov[m.id]?.hidden);
        return firstVisible ? { ...c, mode: firstVisible.id } : c;
      });
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const loadModels = useCallback(async () => {
    try {
      const d = await get<{ models: EngineModel[] }>("/api/studio/engine/models");
      setModels(d.models);
    } catch {
      setModels([]);
    }
  }, []);

  const loadSkills = useCallback(async () => {
    try {
      const list = (await get<{ skills: SkillInfo[] }>("/api/studio/skills")).skills;
      setSkills(list);
      // A hidden or deleted skill must not stay selected for new batches. The Mood board of
      // Creative direction is a built-in entry, not a team skill, so it is always kept.
      setConfig((c) =>
        list.length &&
        !(c.mode === "7" && c.skill === "zaid") &&
        !list.some((s) => s.id === c.skill)
          ? { ...c, skill: list[0].id }
          : c,
      );
    } catch {
      setSkills([]);
    }
  }, []);

  const loadPresets = useCallback(async () => {
    try {
      setPresets((await get<{ presets: Preset[] }>("/api/studio/presets")).presets);
    } catch {
      setPresets([]);
    }
  }, []);

  useEffect(() => {
    void loadState()
      .finally(() => setStateReady(true))
      .then(loadModels)
      .then(loadPresets)
      .then(loadSkills)
      .then(loadLooks);
  }, [loadState, loadModels, loadPresets, loadSkills, loadLooks]);

  // The batches page always shows fresh counts, including batches still generating in the background.
  useEffect(() => {
    if (page !== "running" && page !== "delivered") return;
    void loadState();
    const timer = setInterval(() => {
      if (!document.hidden) void loadState();
    }, 8000);
    return () => clearInterval(timer);
  }, [page, loadState]);

  // Keep the review dialog on the latest copy of its task while the batch refreshes.
  useEffect(() => {
    if (selected) {
      const fresh = tasks.find((t) => t.id === selected.id);
      if (fresh && fresh !== selected) setSelected(fresh);
    }
  }, [tasks, selected]);

  const viewConfig: Config = useMemo(
    () => draft ?? (batch ? (JSON.parse(batch.config) as Config) : config),
    [batch, config, draft],
  );
  /** What the batch was saved with, whatever is being edited in the panel. */
  const savedConfig: Config = useMemo(
    () => (batch ? (JSON.parse(batch.config) as Config) : config),
    [batch, config],
  );
  /** Footwear: pairs without an outfit, scene or background; they must be matched before Generate. */
  const unmatched =
    batch && isFootwear(savedConfig.mode)
      ? sources.filter((s) => s.role === "lead" && needsMatch(parsePicks(s.picks), savedConfig))
          .length
      : 0;
  const locked = (!!batch && !draft) || uploading || savingDraft;
  const canEditBatch = !!batch && batch.state !== "running" && !active;

  async function saveDraft() {
    if (!batch || !draft) return;
    setSavingDraft(true);
    try {
      await action("batch/config", { config: draft, name: batch.name });
      setDraft(null);
      await loadState();
      toast.success("Batch settings updated.");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSavingDraft(false);
    }
  }
  const sourceUrl = (id: string, kind: "original" | "reference" = "reference") =>
    `/api/studio/file?batch=${batch?.id}&id=${id}&kind=${kind}`;
  const outputUrl = (t: Task) =>
    `/api/studio/file?batch=${batch?.id}&id=${t.id}&kind=result&v=${t.output?.split("/").at(-1)}`;

  // Every generated image can be downloaded; approval is an optional mark, not a gate.
  const ready = tasks.filter(
    (t) => !!t.output && (t.status === "ready" || t.status === "approved" || t.status === "review"),
  );
  const effectiveConfig: Config = { ...viewConfig, model: viewConfig.model || engine.model };
  /** Detail photos sent with the images of these products, for engines that charge per photo. */
  const detailsSent = (
    photos: { name: string; role: string }[],
    images: { name: string; count: number }[],
  ) => {
    if (!usesDetailPhotos(effectiveConfig.mode)) return 0;
    const per = new Map<string, number>();
    for (const p of photos)
      if (p.role === "part") per.set(productKey(p.name), (per.get(productKey(p.name)) ?? 0) + 1);
    return images.reduce((n, i) => n + (per.get(productKey(i.name)) ?? 0) * i.count, 0);
  };
  const pendingCost = estimateCost(
    effectiveConfig,
    expectedImages(effectiveConfig, pending),
    undefined,
    detailsSent(
      pending,
      pending
        .filter((p) => p.role === "lead")
        .map((p) => ({ name: p.name, count: cardsPerSource(effectiveConfig) })),
    ),
  );
  const toRun = tasks.filter((t) => t.status === "queued" || t.status === "failed");
  const showCosts = costsShown();
  const spentSoFar = tasks.reduce((n, t) => n + (t.cost || 0), 0);
  const queueCost = estimateCost(
    effectiveConfig,
    toRun.length,
    toRun.map((t) => t.card),
    detailsSent(
      sources,
      toRun.map((t) => ({ name: sources.find((s) => s.id === t.source)?.name ?? "", count: 1 })),
    ),
  );
  const failed = tasks.filter((t) => t.status === "failed");
  const queued = tasks.filter((t) => t.status === "queued");
  const completed = tasks.filter((t) => !!t.output).length;

  function addFiles(picked: PickedFile[], root?: string | null) {
    // Skill campaigns and Zaid creative direction: a folder upload keeps only the _01/_02 shots.
    const fromFolders = picked.some((f) => f.path.includes("/"));
    let trimmed = 0;
    const extras = new Set<PickedFile>();
    if (usesDetailPhotos(viewConfig.mode) && fromFolders) {
      // Creative direction also keeps the other photos of each product, to show the outfit in detail.
      const inFolders = picked.filter((f) => f.path.includes("/"));
      const shots = [...folderShots(inFolders, (f) => f.path).values()];
      for (const s of shots) for (const f of s.extra) extras.add(f);
      const main = new Set(shots.flatMap((s) => s.main));
      const kept = picked.filter((f) => !f.path.includes("/") || main.has(f) || extras.has(f));
      trimmed = picked.length - kept.length;
      picked = kept;
    } else if (usesProductSets(viewConfig.mode) && fromFolders) {
      const kept = picked.filter((f) => !f.path.includes("/") || isCampaignShot(f.path));
      trimmed = picked.length - kept.length;
      picked = kept;
    }
    const names = new Set(pending.map((p) => stemKey(p.name)));
    // Footwear: a photo added to a pair on screen never replaces its main photo by itself.
    const pairs = new Set(pending.map((p) => outfitKey(p.name, "product")));
    const additions: Pending[] = [];
    let rejected = 0;
    for (const f of picked) {
      const { file, path } = f;
      const name = path.replace(/^\/+/, "");
      const key = stemKey(name);
      if (!ACCEPTED_TYPES.includes(file.type) || file.size > MAX_UPLOAD_BYTES || names.has(key)) {
        rejected++;
        continue;
      }
      names.add(key);
      additions.push({
        file,
        name,
        url: URL.createObjectURL(file),
        // Footwear: tags and earlier results are not photos of the shoes.
        role:
          extras.has(f) || (isFootwear(viewConfig.mode) && isNotFlatLay(name))
            ? "supporting"
            : isFootwear(viewConfig.mode) && pairs.has(outfitKey(name, "product"))
              ? "part"
              : "lead",
        ...(extras.has(f) ? { extra: true } : {}),
      });
    }
    setPending((p) => [...p, ...additions]);
    const folders = folderCount(additions.map((a) => a.name));
    if (folders >= 2) {
      toast.success(`${folders} folders · ${additions.length} images added.`);
      if (root) setBatchName((n) => n || root);
    }
    if (trimmed)
      toast.info(
        usesDetailPhotos(viewConfig.mode)
          ? `${trimmed} photos left out: tags, or no _01 or _02 photo of that product.`
          : `${trimmed} photos left out. Only _01 and _02 shots of each product are used.`,
      );
    if (rejected)
      toast.warning(
        `${rejected} files skipped: unsupported, over 12 MB, or duplicate output name.`,
      );
  }

  useEffect(() => saveLastBatch(batch?.id ?? null), [batch?.id]);
  useEffect(() => {
    if (selected) setLastTask(selected);
  }, [selected]);
  useEffect(() => setLastTask(null), [batch?.id]);
  // Every recorded click carries the batch, approach and skill on screen.
  useEffect(() => {
    setTrackContext({ batch: batch?.id ?? null, mode: viewConfig.mode, skill: viewConfig.skill });
  }, [batch?.id, viewConfig.mode, viewConfig.skill]);
  const restoredBatch = useRef(false);
  useEffect(() => {
    if (restoredBatch.current || !batches.length) return;
    restoredBatch.current = true;
    const last = loadLastBatch();
    if (last && batches.some((b) => b.id === last)) void openBatch(last);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batches]);

  async function openBatch(id: string) {
    if (uploading) return;
    setDraft(null);
    setSelection(new Set());
    setOpeningId(id);
    try {
      await open(id);
      setCreating(false);
      setTab("results");
      setPage("studio");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setOpeningId(null);
    }
  }

  async function deleteBatchById(b: Batch) {
    if (
      !window.confirm(`Delete "${b.name}" with all originals and results? This cannot be undone.`)
    )
      return;
    try {
      if (batch?.id === b.id) await remove();
      else await del(`/api/studio/batch?batch=${encodeURIComponent(b.id)}`);
      await loadState();
      toast.success("Batch deleted.");
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  // The workbench shows an open batch, or a new one being put together from your own files.
  useEffect(() => {
    if (page === "studio" && !batch && !openingId && !creating) setPage("running");
  }, [page, batch, openingId, creating]);

  /** Photos from this computer instead of from Drive: an empty workbench to drop them into. */
  function startOwn() {
    if (uploading) return;
    if (
      batch &&
      pending.length > 0 &&
      !window.confirm(
        `${pending.length} photos of "${batch.name}" are not uploaded yet. Leave them out and start a new batch?`,
      )
    )
      return;
    close();
    dropPhotos();
    // Every new batch starts on the normal AI Baby photos and on Auto for boy or girl.
    setConfig((c) => ({ ...c, babyCollection: "", babyGender: "auto", refs: [] }));
    setDraft(null);
    setSelection(new Set());
    setTab("sources");
    setCreating(true);
    setPage("studio");
  }

  /** Empties the batch being put together: its photos, its name and the choices made for them. */
  function dropPhotos() {
    for (const p of pending) URL.revokeObjectURL(p.url);
    setPending([]);
    setBatchName("");
    setGenders({});
    setRefPicks({});
  }

  /** Cancels a batch that is not saved yet. The approach and its settings stay as they are. */
  function cancelBatch() {
    if (batch || uploading) return;
    const what = pending.length === 1 ? "this photo" : `these ${pending.length} photos`;
    if (!window.confirm(`Remove ${what} and start again?`)) return;
    dropPhotos();
    // Such as the offer to add another folder to the same batch.
    toast.dismiss();
    setTab("sources");
  }

  /** The main page: goes back to the batch being put together, or starts an empty one. */
  function newBatch() {
    if (uploading || (!batch && creating)) setPage("studio");
    else startOwn();
  }

  /** Changes the approach of the batch being put together. */
  function chooseMode(mode: ModeInfo["id"]) {
    setConfig((c) => ({
      ...c,
      mode,
      input: usesFlatLays(mode) ? "flatlay" : mode === "1" || mode === "6" ? c.input : "model",
      ratio: usesFlatLays(mode) ? "1:1" : c.ratio,
      // Zaid creative direction opens on Zaid's own mood board; the campaigns never use it.
      skill: mode === "7" ? "zaid" : c.skill === "zaid" ? "editorial" : c.skill,
      // The skill prompt builder writes its own scene text; the default prompt would only confuse it.
      prompt: isSkillCampaign(mode)
        ? isSkillCampaign(c.mode)
          ? c.prompt
          : ""
        : mode === "7"
          ? zaidDirection
          : mode === "9" || usesFlatLays(mode)
            ? ""
            : usesBuilder(c.mode) || !c.prompt
              ? DEFAULT_PROMPT
              : c.prompt,
    }));
  }

  /** AI Baby: products with their own boy or girl choice, by outfit key; the others follow the batch. */
  const [genders, setGenders] = useState<Record<string, BabyGender>>({});
  const sortingPhotos = pending.some((p) => p.sorting);
  // Before the other sorting: it hands the photos over when the approach changes.
  useShoeSort(isFootwear(viewConfig.mode) && !batch, pending, setPending);
  useBabySort(viewConfig, isBaby(viewConfig.mode) && !batch, pending, setPending);
  const detailing = usesDetailPhotos(viewConfig.mode);
  useDetailSort(detailing && !batch, pending, setPending);
  /** Reference photos chosen before saving, by product key. */
  const [refPicks, setRefPicks] = useState<Record<string, RefPicks>>({});
  // Choices belong to the library they were made in; another approach has no detail photos.
  const libraryId = `${viewConfig.mode}|${viewConfig.skill}|${viewConfig.babyCollection ?? ""}`;
  const lastLibrary = useRef(libraryId);
  useEffect(() => {
    if (lastLibrary.current === libraryId) return;
    lastLibrary.current = libraryId;
    setRefPicks({});
    if (!batch) setConfig((c) => (c.refs?.length ? { ...c, refs: [] } : c));
  }, [libraryId, batch]);
  useEffect(() => {
    if (detailing || batch || isFootwear(viewConfig.mode)) return;
    setPending((all) =>
      all.some((p) => p.extra || p.role === "part")
        ? all
            .filter((p) => !p.extra)
            .map((p) => (p.role === "part" ? { ...p, role: "supporting" as const } : p))
        : all,
    );
  }, [detailing, batch, viewConfig.mode]);
  async function pickRef(key: string, card: number, ref: string | null, id?: string) {
    if (id) {
      try {
        await action("references/pick", { id, card, ref });
      } catch (e) {
        toast.error((e as Error).message);
      }
      return;
    }
    setRefPicks((all) => {
      const mine = { ...all[key] };
      if (ref) mine[card] = ref;
      else delete mine[card];
      return { ...all, [key]: mine };
    });
  }

  async function saveBatch() {
    if (!pending.length || uploading || sortingPhotos) return;
    setUploading(true);
    try {
      const id = batch
        ? batch.id
        : (
            await post<{ id: string }>("/api/studio/batch", {
              name: batchName || `Batch · ${new Date().toLocaleDateString("en-GB")}`,
              config: effectiveConfig,
            })
          ).id;
      // AI Baby: each baby has one leading photo. A retry keeps the places of the first attempt.
      const places = isFootwear(effectiveConfig.mode)
        ? arrangeShoes(pending).map((role) => ({ role, baby: null }))
        : isBaby(effectiveConfig.mode)
          ? placePicked(pending, effectiveConfig.babyOutfit)
          : null;
      const queue = pending
        .map((p, i) => ({
          ...p,
          placed: (batch && p.placed) || places?.[i] || { role: p.role, baby: null },
        }))
        // Extra folder photos that are not used stay on the computer.
        .filter((p) => !(p.extra && p.role === "supporting"));
      let uploaded = 0;
      const remaining: Pending[] = [];
      setProgress({ done: 0, total: queue.length });
      // Four uploads in flight at once: resizing happens in the browser while other files transfer.
      const worker = async () => {
        for (;;) {
          const p = queue.shift();
          if (!p) return;
          const form = new FormData();
          form.append("file", p.file);
          form.append("name", p.name);
          form.append("role", p.placed.role);
          if (p.placed.baby) form.append("baby", String(p.placed.baby));
          const gender =
            isBaby(effectiveConfig.mode) && genders[outfitKey(p.name, effectiveConfig.babyOutfit)];
          if (gender) form.append("gender", gender);
          const refs = refPicks[pickKey(effectiveConfig, p.name)];
          if (refs && p.placed.role === "lead" && picksReferences(effectiveConfig.mode))
            form.append("refs", JSON.stringify(refs));
          try {
            form.append("reference", await makeReference(p.file), "reference.jpg");
            await postForm(`/api/studio/upload?batch=${id}`, form);
            uploaded++;
            URL.revokeObjectURL(p.url);
          } catch (e) {
            remaining.push(p);
            toast.error(`${p.name}: ${(e as Error).message}`);
          }
          setProgress((pr) => (pr ? { ...pr, done: pr.done + 1 } : pr));
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));
      setPending(remaining);
      setProgress(null);
      await open(id);
      setCreating(false);
      await loadState();
      if (uploaded) {
        const match = isFootwear(effectiveConfig.mode);
        toast.success(
          `${uploaded} originals saved. ${match ? "Matching the shoes now." : "Ready to generate."}`,
        );
        setTab(match ? "match" : "results");
      } else toast.error("No images uploaded. Original selections are kept.");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function runAction(path: string, body?: Record<string, unknown>) {
    setActing(true);
    try {
      await action(path, body);
      await loadState();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setActing(false);
    }
  }

  async function start() {
    if (
      !engine.configured &&
      engine.openai === "none" &&
      engine.google === "none" &&
      engine.fal === "none"
    ) {
      setConnection(true);
      return;
    }
    if (queueCost.known && spendThreshold > 0 && queueCost.total > spendThreshold) {
      const ok = window.confirm(
        showCosts
          ? `This run is estimated at ${formatUsd(queueCost.total)} for ${queueCost.images} images on ${effectiveConfig.model}. Continue?`
          : `This is a large run: ${queueCost.images} paid images on ${effectiveConfig.model}. Continue?`,
      );
      if (!ok) return;
    }
    // Edits still open in the panel are what the user sees: apply them before the run starts.
    if (draft && batch) {
      setSavingDraft(true);
      try {
        await action("batch/config", { config: draft, name: batch.name });
        setDraft(null);
      } catch (e) {
        toast.error((e as Error).message);
        return;
      } finally {
        setSavingDraft(false);
      }
    }
    setTab("results");
    track("start", {
      mode: viewConfig.mode,
      skill: viewConfig.skill,
      model: viewConfig.model,
      size: viewConfig.size,
      ratio: viewConfig.ratio,
      count: viewConfig.count,
      sources: sources.length,
    });
    await runAction("start");
  }

  async function revise(edit: string) {
    if (!selected) return;
    await runAction("revise", { id: selected.id, edit });
    toast.info("Revision queued. The previous result stays until the new one arrives.");
  }

  /** Re-run several finished images with one revision text (empty ids = every generated image). */
  async function reviseAll(ids: string[], edit: string): Promise<number> {
    if (!batch) return 0;
    // Through the batch action so the view applies the queued tasks at once and the tick
    // keeps polling until the new images arrive; no refresh needed.
    await action("revise-all", { ids: ids.length ? ids : undefined, edit });
    setSelection(new Set());
    return ids.length || tasks.filter((t) => !!t.output).length;
  }

  async function approveTasks(ids: string[]) {
    if (!batch) return;
    const id = batch.id;
    try {
      for (const task of ids) await post("/api/studio/approve", { batch: id, id: task });
    } finally {
      await open(id);
    }
  }

  /** Settings changes, recorded once per field per moment (typing is not spelled out). */
  const lastConfigTrack = useRef<Record<string, number>>({});
  function trackConfig(patch: Partial<Config>) {
    const at = Date.now();
    for (const [key, value] of Object.entries(patch)) {
      if (at - (lastConfigTrack.current[key] ?? 0) < 1500) continue;
      lastConfigTrack.current[key] = at;
      track("config", {
        field: key,
        value: typeof value === "string" && value.length > 60 ? `${value.slice(0, 60)}…` : value,
      });
    }
  }

  /** Keep this image's skill prompt as a reusable look for its skill. */
  async function saveLook(t: Task) {
    const name = window.prompt("Name this look (for example: Paris corner, golden hour)");
    if (!name?.trim()) return;
    try {
      await post("/api/studio/looks", { task: t.id, name: name.trim() });
      await loadLooks();
      toast.success(`Saved look "${name.trim()}". Pick it under Direction for this skill.`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  /** Save one AI result with the same name and format the export would use. */
  async function downloadOne(t: Task) {
    const src = sources.find((x) => x.id === t.source);
    if (!t.output || !src) return;
    try {
      const srcExt = outputExt(t.output);
      let blob = await (await fetch(outputUrl(t))).blob();
      let ext = srcExt;
      const fit = viewConfig.outputSize !== "quality";
      // The size setting wins: "1 to 1.9 MB" fits every image (a PNG choice exports as JPG, since
      // PNG cannot be sized without losing resolution); "As generated" keeps the engine's file.
      const format = exportFormat(viewConfig);
      if (format && (fit || srcExt !== format)) {
        blob = fit
          ? await fitImage(blob, format, viewConfig.outputQuality || 90)
          : await convertImage(blob, format, viewConfig.outputQuality || 90);
        ext = format;
      }
      const name = resultName(t, outputNumbers(), ext);
      saveBlob(blob, name.split("/").pop() ?? name);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  // Review navigation across generated images, in grid order.
  const reviewable = tasks.filter((t) => !!t.output);
  const selectedIndex = selected ? reviewable.findIndex((t) => t.id === selected.id) : -1;
  const goPrev = selectedIndex > 0 ? () => setSelected(reviewable[selectedIndex - 1]) : undefined;
  const goNext =
    selectedIndex >= 0 && selectedIndex < reviewable.length - 1
      ? () => setSelected(reviewable[selectedIndex + 1])
      : undefined;

  async function deleteBatch() {
    track("delete-batch", { images: tasks.length });
    if (!batch || active) return;
    if (
      !window.confirm(
        `Delete "${batch.name}" with all originals and results? This cannot be undone.`,
      )
    )
      return;
    try {
      await remove();
      await loadState();
      setTab("sources");
      toast.success("Batch deleted.");
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  /** The name a photo's results are numbered under: AI Baby always uses the bare product number. */
  const resultSource = (name: string) =>
    usesFlatLays(viewConfig.mode) ? babySourceName(name) : name;

  /** Photos with the same key are one product: its images sit, and are downloaded, together. */
  const setKey = (name: string) =>
    usesFlatLays(viewConfig.mode) ? outfitKey(name, photoGrouping(viewConfig)) : productKey(name);

  /** The export name of one result. The babies of a pack or set are `<product number>_1_<baby>`. */
  function resultName(t: Task, numbers: Map<Task, number>, ext: string): string {
    const src = sources.find((x) => x.id === t.source)!;
    if (isFootwear(viewConfig.mode)) return footResultName(src.name, t.card, ext);
    if (!isBaby(viewConfig.mode) || !src.baby)
      return outputName(resultSource(src.name), numbers.get(t) ?? 1, ext);
    const first = sources.find(
      (x) => x.role === "lead" && x.baby === 1 && setKey(x.name) === setKey(src.name),
    );
    return packResultName((first ?? src).name, src.baby, ext);
  }

  /** Every generated image's number within its product, over the whole batch, so names are stable. */
  function outputNumbers(): Map<Task, number> {
    const byId = new Map(sources.map((x) => [x.id, x]));
    return numberOutputs(
      ready,
      (t) => resultSource(byId.get(t.source)?.name ?? ""),
      (t) => t.card,
    );
  }

  /** ZIP entries for a list of results, named and converted the way the export does it. */
  function zipEntriesFor(list: Task[]): ZipEntry[] {
    const numbers = outputNumbers();
    const format = exportFormat(viewConfig);
    return list.map((t) => {
      const srcExt = outputExt(t.output);
      const fit = viewConfig.outputSize !== "quality";
      const convert =
        format && (fit || srcExt !== format)
          ? { format, quality: viewConfig.outputQuality || 90, fit }
          : undefined;
      return {
        name: resultName(t, numbers, convert?.format ?? srcExt),
        url: outputUrl(t),
        convert,
      };
    });
  }

  /** The generated images of one product set (same product id, e.g. _01 and _02) as one ZIP, folder kept. */
  async function downloadSet(t: Task) {
    if (exporting) return;
    const byId = new Map(sources.map((x) => [x.id, x]));
    const key = setKey(byId.get(t.source)?.name ?? "");
    const members = ready.filter((x) => setKey(byId.get(x.source)?.name ?? "") === key);
    if (!members.length) {
      toast.error("No generated images in this set yet.");
      return;
    }
    setExporting(true);
    try {
      const folder =
        (byId.get(t.source)?.name ?? "").split("/").slice(0, -1).pop() ||
        productKey(byId.get(t.source)?.name ?? "");
      const entries = zipEntriesFor(members);
      // The set's originals go in beside the AI images, in the same folder.
      const originals = sources.filter(
        (s) =>
          setKey(s.name) === key &&
          !(isBaby(viewConfig.mode) && s.role === "supporting") &&
          // Detail photos only help the engine; the download stays as it was.
          !(detailing && s.role !== "lead" && !isCampaignShot(s.name)),
      );
      for (const s of originals) entries.push({ name: s.name, url: sourceUrl(s.id, "original") });
      await saveZips(await buildZips(entries), `${safeArchiveName(folder)}-AI`);
      toast.success(`${members.length + originals.length} files of ${folder} downloaded.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setExporting(false);
    }
  }

  async function downloadZip() {
    if (!batch || exporting) return;
    const chosen = ready.filter((t) => selection.size === 0 || selection.has(t.id));
    if (!chosen.length) {
      toast.error("No generated images to download yet.");
      return;
    }
    setExporting(true);
    try {
      const entries = zipEntriesFor(chosen);
      // Originals sit next to their AI images, in the same product folder, under their own name.
      const originalsIncluded = exportsOriginals(viewConfig);
      if (originalsIncluded) {
        // Only the originals of the images being exported: a selection never ships extra folders.
        const wanted = new Set(chosen.map((t) => t.source));
        if (isBaby(viewConfig.mode))
          for (const s of sources)
            if (s.role === "lead" && wanted.has(s.id))
              for (const part of sources)
                if (
                  part.role === "part" &&
                  part.baby === s.baby &&
                  setKey(part.name) === setKey(s.name)
                )
                  wanted.add(part.id);
        for (const s of sources)
          if (wanted.has(s.id)) entries.push({ name: s.name, url: sourceUrl(s.id, "original") });
      }
      if (selection.size)
        toast.info(
          `Exporting the ${chosen.length} selected image${chosen.length === 1 ? "" : "s"} only.`,
        );
      setExportDone([0, entries.length]);
      const parts = await buildZips(entries, undefined, (d, t) => setExportDone([d, t]));
      setExportDone(null);
      await saveZips(parts, `${safeArchiveName(batch.name)}-AI`);
      track("export", {
        images: chosen.length,
        selected: selection.size > 0,
        parts: parts.length,
        originals: originalsIncluded,
        format: exportFormat(viewConfig) ?? "as generated",
      });
      if (parts.length > 1)
        toast.success(`Export split into ${parts.length} ZIP files of up to 1.4 GB each.`);
      toast.success(`${chosen.length} results exported.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setExporting(false);
      setExportDone(null);
    }
  }

  async function signOut() {
    await post("/api/auth/logout").catch(() => {});
    onSignedOut();
  }

  const selectedSource = selected ? (sources.find((s) => s.id === selected.source) ?? null) : null;
  const running = batch?.state === "running";
  const inflight = tasks.filter((t) => t.status === "processing");
  const settled = tasks.filter(
    (t) => t.status === "ready" || t.status === "approved" || t.status === "failed",
  );
  const costTag =
    showCosts && queueCost.images && queueCost.known ? ` · ≈ ${formatUsd(queueCost.total)}` : "";
  // A batch that already ran and stopped (paused on an error, or idle with work left) resumes rather than starts.
  const resumes = !!batch && batch.state === "paused" && queued.length > 0;
  const startLabel =
    (failed.length && !queued.length
      ? `Retry ${failed.length}`
      : resumes
        ? `Resume ${queued.length}`
        : `Generate ${queued.length || ""}`.trim()) + costTag;

  /** The approaches the team uses: renamed as they like, without the hidden ones. */
  const approaches = applyModeOverrides(modeOverrides).filter((m) => !modeOverrides[m.id]?.hidden);
  const runningCount = batches.filter((b) => !isFinished(b)).length;
  const connected =
    engine.configured ||
    engine.openai !== "none" ||
    engine.google !== "none" ||
    engine.fal !== "none";

  return (
    <div className={`studio shell ${settingsOpen ? "settings-open" : ""}`}>
      <BootScreen done={booted} />
      <aside className="rail">
        <a href="/" className="rail-brand" aria-label="Max Fashion Studio">
          <i>M</i>
          <div>
            <b>Max Fashion Studio</b>
            <span>Image studio</span>
          </div>
        </a>
        <h6>Start</h6>
        <nav className="rail-nav" aria-label="Start">
          <button
            className={page === "studio" && !batch ? "active" : ""}
            onClick={newBatch}
            title={inboxCount > 0 ? `${inboxCount} folders waiting in Drive` : undefined}
          >
            <i>+</i>New batch{inboxCount > 0 && <em className="hot">{inboxCount}</em>}
          </button>
        </nav>
        <h6>Production line</h6>
        <nav className="rail-nav" aria-label="Production line">
          <button className={page === "running" ? "active" : ""} onClick={() => setPage("running")}>
            <i>1</i>Running<em>{runningCount}</em>
          </button>
          <button className={page === "video" ? "active" : ""} onClick={() => setPage("video")}>
            <i>2</i>Video<em>{video.open}</em>
          </button>
          <button
            className={page === "delivered" ? "active" : ""}
            onClick={() => setPage("delivered")}
          >
            <i>3</i>Delivered<em>{batches.length - runningCount}</em>
          </button>
        </nav>
        {batch && (
          <>
            <h6>Open batch</h6>
            <nav className="rail-nav" aria-label="Open batch">
              <button
                className={page === "studio" ? "active" : ""}
                onClick={() => setPage("studio")}
                title={batch.name}
              >
                <i>B</i>
                <span className="rail-clip">{batch.name}</span>
              </button>
            </nav>
          </>
        )}
        <h6>Library</h6>
        <nav className="rail-nav" aria-label="Library">
          <button
            className={page === "skills" ? "active" : ""}
            onClick={() => {
              setSkillOpen(null);
              setPage("skills");
            }}
          >
            <i>S</i>Skills<em>{approaches.length}</em>
          </button>
          <button className={page === "models" ? "active" : ""} onClick={() => setPage("models")}>
            <i>M</i>Models
          </button>
          <button className={page === "tracker" ? "active" : ""} onClick={() => setPage("tracker")}>
            <i>T</i>Tracker
          </button>
        </nav>
        <div className="rail-grow" />
        <button className="rail-ask" onClick={() => setAsk(true)}>
          Ask the studio<kbd>/</kbd>
        </button>
        <div className="rail-health" aria-label="Connections">
          <button onClick={() => setConnection("drive")}>
            <span className={`rail-dot ${drive?.connected && !drive.error ? "on" : ""}`} />
            <b>Google Drive</b>
            <span>
              {!drive?.connected
                ? "not connected"
                : drive.error
                  ? "needs a look"
                  : `synced ${syncedAgo(drive.lastSync)}`}
            </span>
          </button>
          <button onClick={() => setConnection(true)}>
            <span className={`rail-dot ${connected ? "on" : ""}`} />
            <b>Images</b>
            <span>
              {connected
                ? (models.find((m) => m.slug === engine.model)?.name ?? engine.model ?? "connected")
                : "not connected"}
            </span>
          </button>
          <button onClick={() => setPage("video")}>
            <span className={`rail-dot ${video.connected ? "on" : ""}`} />
            <b>Video · Kling</b>
            <span>{video.connected ? "connected" : "not connected"}</span>
          </button>
          <button className="rail-settings" onClick={() => setConnection(true)}>
            Connection settings
          </button>
        </div>
        <div className="rail-user">
          <button
            className="rail-icon"
            onClick={toggleTheme}
            title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <button
            className={`rail-icon ${page === "security" ? "active" : ""}`}
            onClick={() => setPage("security")}
            title="Security"
            aria-label="Security"
          >
            <ShieldCheck size={15} />
          </button>
          {user.role === "admin" && (
            <button
              className={`rail-icon ${page === "admin" ? "active" : ""}`}
              onClick={() => setPage("admin")}
              title="Admin"
              aria-label="Admin"
            >
              <Settings2 size={15} />
            </button>
          )}
          <button className="rail-out" onClick={() => void signOut()} title={user.email}>
            <LogOut size={14} /> {user.name}
          </button>
        </div>
      </aside>
      {ask && (
        <Suspense fallback={null}>
          <AskPalette
            onClose={() => setAsk(false)}
            onAsk={(text) => {
              setAsk(false);
              setAskSeed(text);
              setPage("chat");
            }}
            onAction={(a) => {
              setAsk(false);
              if (a === "drive") {
                void post("/api/studio/drive/sync")
                  .catch(() => {})
                  .finally(() => setDriveChanged((n) => n + 1));
                newBatch();
              } else setPage(a === "running" ? "running" : "delivered");
            }}
          />
        </Suspense>
      )}

      <main className={page === "chat" ? "main-chat" : undefined}>
        {page === "chat" ? (
          <AssistantPage
            seed={askSeed}
            userId={user.id}
            batchId={batch?.id ?? null}
            batchName={batch?.name}
            taskId={lastTask?.id ?? null}
            taskName={lastTask ? sources.find((s) => s.id === lastTask.source)?.name : undefined}
            configured={(engine.anthropic ?? "none") !== "none"}
            github={!!engine.developer}
            onChanged={async () => {
              await loadState();
              if (batch) await open(batch.id);
            }}
          />
        ) : page === "admin" ? (
          <>
            <div className="page-heading">
              <div>
                <div className="eyebrow">ADMINISTRATION</div>
                <h1>Team, spend and workspace settings.</h1>
                <p>Invite code, spend confirmation, retention, notifications and member access.</p>
              </div>
            </div>
            <Suspense fallback={null}>
              <AdminView me={user.id} />
            </Suspense>
          </>
        ) : page === "video" ? (
          <Suspense fallback={null}>
            <VideoPage
              admin={user.role === "admin"}
              onCount={onVideoCount}
              onPick={() => setPage("delivered")}
            />
          </Suspense>
        ) : page === "running" || page === "delivered" ? (
          <Suspense fallback={null}>
            <PipelinePage
              view={page}
              batches={batches}
              skills={skills}
              modes={applyModeOverrides(modeOverrides)}
              busyId={openingId}
              onOpen={(id) => void openBatch(id)}
              onDelete={(b) => void deleteBatchById(b)}
              onRefresh={loadState}
              onNew={newBatch}
            />
          </Suspense>
        ) : page === "tracker" ? (
          <Suspense fallback={null}>
            <TrackerPage />
          </Suspense>
        ) : page === "models" ? (
          <Suspense fallback={null}>
            <ModelsPage />
          </Suspense>
        ) : page === "security" ? (
          <Suspense fallback={null}>
            <SecurityPage />
          </Suspense>
        ) : page === "skills" ? (
          <Suspense fallback={null}>
            <SkillsPage
              modes={approaches}
              open={skillOpen}
              onOpen={setSkillOpen}
              onStart={(id) => {
                if (uploading) return void toast.info("Wait until the photos are uploaded.");
                if (batch || !creating) startOwn();
                else setPage("studio");
                chooseMode(id);
              }}
              skills={skills}
              mood={{
                info: moodBoard,
                direction: zaidDirection,
                onSaved: (info, direction) => {
                  setMoodBoard(info);
                  if (direction === undefined) return;
                  // A batch being prepared with the untouched default follows the new text.
                  if (!batch)
                    setConfig((c) =>
                      c.mode === "7" && c.prompt === zaidDirection
                        ? { ...c, prompt: direction }
                        : c,
                    );
                  setZaidDirection(direction);
                },
              }}
              admin={user.role === "admin"}
              onSaved={(list) => setSkills(list)}
            />
          </Suspense>
        ) : (
          <>
            {!batch && (
              <DriveStrip
                key={driveChanged}
                skills={skills}
                admin={user.role === "admin"}
                onCount={setInboxCount}
                onOpenBatch={(id) => void openBatch(id)}
                onConnect={() => setConnection("drive")}
                onUpload={() => folderPicker.current?.()}
              />
            )}
            <div className="page-heading">
              <div>
                {batch && <div className="eyebrow">BATCH</div>}
                <h1>{batch?.name ?? "New batch"}</h1>
                <p>
                  {batch
                    ? `${sources.length} original${sources.length === 1 ? "" : "s"} · ${tasks.length} image${tasks.length === 1 ? "" : "s"}`
                    : "Choose your production approach, then add photos or whole folders."}
                </p>
              </div>
            </div>

            <ModeCards
              value={viewConfig.mode}
              disabled={locked}
              overrides={modeOverrides}
              canEdit={user.role === "admin"}
              onOverridesChanged={(ov) => {
                setModeOverrides(ov);
                setConfig((c) => {
                  if (!ov[c.mode]?.hidden) return c;
                  const firstVisible = MODES.find((m) => !ov[m.id]?.hidden);
                  return firstVisible ? { ...c, mode: firstVisible.id } : c;
                });
              }}
              onChange={chooseMode}
            />

            <div className="workbench">
              <button
                type="button"
                className="settings-fab"
                onClick={() => setSettingsOpen((v) => !v)}
                aria-expanded={settingsOpen}
              >
                <SlidersHorizontal size={16} />
                {settingsOpen ? "Close settings" : "Settings"}
              </button>
              {settingsOpen && (
                <div className="sheet-backdrop" onClick={() => setSettingsOpen(false)} />
              )}
              <CreativePanel
                looks={looks}
                productGenders={batch ? sources.map((s) => s.gender) : Object.values(genders)}
                onLooksChanged={() => void loadLooks()}
                config={viewConfig}
                locked={locked}
                saved={!!batch}
                models={models}
                defaultModel={engine.model}
                onChange={(patch) => {
                  trackConfig(patch);
                  if (draft) setDraft((d) => (d ? { ...d, ...patch } : d));
                  else setConfig((c) => ({ ...c, ...patch }));
                }}
                editing={!!draft}
                canEdit={canEditBatch}
                saving={savingDraft}
                onEdit={() => batch && setDraft(JSON.parse(batch.config) as Config)}
                onSave={() => void saveDraft()}
                onCancel={() => setDraft(null)}
                presets={presets}
                onPresetsChanged={loadPresets}
                defaultDirection={zaidDirection}
                onDirectionSaved={setZaidDirection}
                moodBoard={moodBoard}
                onMoodBoardChanged={setMoodBoard}
                skills={skills}
                onSkillsChanged={(list, id) => {
                  setSkills(list);
                  if (id && !draft) setConfig((c) => ({ ...c, skill: id }));
                  else if (
                    !(viewConfig.mode === "7" && viewConfig.skill === "zaid") &&
                    !list.some((s) => s.id === viewConfig.skill) &&
                    !draft &&
                    list[0]
                  )
                    setConfig((c) => ({ ...c, skill: list[0].id }));
                }}
              />

              <section className="media-panel">
                <div className="media-heading">
                  <div>
                    <span className="step">03</span>
                    <h2>{batch ? batch.name : "Your image batch"}</h2>
                  </div>
                  {batches.length > 0 && (
                    <Select value={batch?.id || ""} onValueChange={openBatch} disabled={uploading}>
                      <SelectTrigger className="batch-picker" aria-label="Saved batches">
                        <FolderOpen size={15} />
                        <SelectValue placeholder="Saved batches" />
                      </SelectTrigger>
                      <SelectContent>
                        {batches.map((b) => (
                          <SelectItem key={b.id} value={b.id}>
                            {b.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>

                {error && (
                  <div role="alert" className="error-banner">
                    {error}
                    <button onClick={() => void loadState()}>Retry</button>
                  </div>
                )}
                {batch?.last_error && batch.state === "paused" && (
                  <div role="alert" className="error-banner">
                    Paused: {batch.last_error}
                    <button onClick={() => void runAction("retry")}>Resume</button>
                  </div>
                )}

                <Tabs value={tab} onValueChange={setTab} className="media-tabs">
                  <div className="tabbar">
                    <TabsList className="tabs-list">
                      <TabsTrigger value="sources">
                        Originals <span>{batch ? sources.length : pending.length}</span>
                      </TabsTrigger>
                      <TabsTrigger value="results">
                        Results <span>{completed}</span>
                      </TabsTrigger>
                      {batch && isFootwear(viewConfig.mode) && (
                        <TabsTrigger value="match">
                          Match <span>{unmatched ? `${unmatched} open` : "done"}</span>
                        </TabsTrigger>
                      )}
                    </TabsList>
                    <span className="format-note">JPG · PNG · WEBP</span>
                  </div>
                  <TabsContent value="sources">
                    <SourcesTab
                      batchOpen={!!batch}
                      config={viewConfig}
                      sources={sources}
                      pending={pending}
                      uploading={uploading}
                      batchName={batchName}
                      sourceUrl={(id) => sourceUrl(id)}
                      onFiles={addFiles}
                      folderPicker={folderPicker}
                      onRemove={(url) => {
                        URL.revokeObjectURL(url);
                        setPending((a) => a.filter((x) => x.url !== url));
                      }}
                      onRole={(url, role) =>
                        setPending((a) =>
                          a.map((x) => (x.url === url ? { ...x, role, touched: true } : x)),
                        )
                      }
                      onRoles={(urls, role) => {
                        const set = new Set(urls);
                        setPending((a) =>
                          a.map((x) => (set.has(x.url) ? { ...x, role, touched: true } : x)),
                        );
                      }}
                      onRoleList={(roles) => {
                        const at = new Map(pending.map((p, i) => [p.url, roles[i]]));
                        setPending((a) =>
                          a.map((x) => {
                            const role = at.get(x.url) ?? x.role;
                            return x.role === role ? x : { ...x, role, touched: true };
                          }),
                        );
                      }}
                      onPack={(key, pack) =>
                        setPending((a) =>
                          a.map((x) =>
                            outfitKey(x.name, viewConfig.babyOutfit) === key
                              ? { ...x, pack, baby: pack ? x.sortedBaby : 1, touched: true }
                              : x,
                          ),
                        )
                      }
                      genders={genders}
                      onGender={(key, gender) =>
                        setGenders((g) => {
                          const next = { ...g };
                          if (gender) next[key] = gender;
                          else delete next[key];
                          return next;
                        })
                      }
                      onBaby={(url, baby) =>
                        setPending((a) =>
                          a.map((x) => (x.url === url ? { ...x, baby, touched: true } : x)),
                        )
                      }
                      onBatchName={setBatchName}
                      tasks={tasks}
                      refPicks={refPicks}
                      onRefPick={batch && (active || draft || uploading) ? undefined : pickRef}
                      onDetail={
                        batch && !active && !draft && !uploading
                          ? (id, used) =>
                              void action("sources/detail", { id, used }).catch((e) =>
                                toast.error((e as Error).message),
                              )
                          : undefined
                      }
                      skills={skills}
                      canAssignSkill={
                        !!batch && viewConfig.mode === "7" && batch.state !== "running"
                      }
                      onAssignSkill={(ids, skill) => action("sources/skill", { ids, skill })}
                      moodBoardHidden={!!moodBoard?.hidden}
                      moodBoardTitle={moodBoard?.title}
                    />
                  </TabsContent>
                  {batch && isFootwear(viewConfig.mode) && (
                    <TabsContent value="match">
                      <FootwearMatch
                        key={batch.id}
                        config={savedConfig}
                        sources={sources}
                        tasks={tasks}
                        locked={active || !!draft || uploading}
                        sourceUrl={(id) => sourceUrl(id)}
                        action={action}
                      />
                    </TabsContent>
                  )}
                  <TabsContent value="results">
                    <ResultsTab
                      tasks={tasks}
                      sources={detailing ? sources.filter((s) => s.role !== "part") : sources}
                      mode={viewConfig.mode}
                      running={running}
                      selection={selection}
                      outputUrl={outputUrl}
                      sourceUrl={(id) => sourceUrl(id)}
                      onSelect={(id, on) =>
                        setSelection((a) => {
                          const n = new Set(a);
                          if (on) n.add(id);
                          else n.delete(id);
                          return n;
                        })
                      }
                      onClearSelection={() => setSelection(new Set())}
                      onOpen={setSelected}
                      onRetryTask={(t) => void runAction("task/retry", { id: t.id })}
                      onDownloadTask={(t) => void downloadOne(t)}
                      onDownloadSet={(t) => void downloadSet(t)}
                      skills={skills}
                      batchSkill={viewConfig.skill}
                      moodBoardHidden={!!moodBoard?.hidden}
                      moodBoardTitle={moodBoard?.title}
                      canAssignSkill={
                        !!batch && viewConfig.mode === "7" && batch.state !== "running"
                      }
                      onAssignSkill={(ids, skill) => action("sources/skill", { ids, skill })}
                      onReviseAll={reviseAll}
                      onApprove={approveTasks}
                      onVideo={setClips}
                    />
                  </TabsContent>
                </Tabs>

                {batch && pending.length > 0 && (
                  <div className="error-banner">
                    {pending.length} uploads need retry.
                    <button onClick={() => void saveBatch()} disabled={uploading}>
                      Retry uploads
                    </button>
                  </div>
                )}

                <footer className="batch-footer">
                  <div>
                    <strong>
                      {batch
                        ? `${ready.length} generated · download any time${showCosts && spentSoFar ? ` · spent ≈ ${formatUsd(spentSoFar)}` : ""}${showCosts && queueCost.images && queueCost.known ? ` · next run ≈ ${formatUsd(queueCost.total)}` : ""}`
                        : `${isFootwear(viewConfig.mode) ? `${pending.filter((p) => p.role !== "supporting").length} photos used` : `${pending.length} images selected`}${pendingCost.images && pendingCost.known ? ` · ${pendingCost.images} AI results${showCosts ? ` ≈ ${formatUsd(pendingCost.total)}` : ""}` : ""}`}
                    </strong>
                    <span>
                      {running
                        ? "Generation continues on the server even if you close this tab."
                        : batch?.state === "paused" && batch.last_error
                          ? `Paused after an error: ${batch.last_error}`
                          : batch
                            ? unmatched
                              ? "Match every pair of shoes in the Match tab, then press Generate."
                              : showCosts && queueCost.images && queueCost.known
                                ? `Estimate at ${formatUsd(queueCost.perImage)} per image on ${effectiveConfig.model}${queueCost.economy ? " (economy)" : ""}. Retries and revisions cost extra.`
                                : "Originals and results are saved."
                            : showCosts && pendingCost.images && pendingCost.known
                              ? `Estimate at ${formatUsd(pendingCost.perImage)} per image on ${effectiveConfig.model}${pendingCost.economy ? " (economy)" : ""}. Originals will be saved before generation.`
                              : "Originals will be saved before generation."}
                    </span>
                  </div>
                  <div className="footer-actions">
                    {!batch ? (
                      <>
                        <button
                          className="primary"
                          onClick={() => void saveBatch()}
                          disabled={
                            !pending.length ||
                            uploading ||
                            sortingPhotos ||
                            (isFootwear(viewConfig.mode) && !viewConfig.footCategory)
                          }
                          title={
                            isFootwear(viewConfig.mode) && !viewConfig.footCategory
                              ? "Choose a category first"
                              : undefined
                          }
                        >
                          {uploading ? (
                            <LoaderCircle className="spinning" size={17} />
                          ) : (
                            <Upload size={17} />
                          )}
                          {progress ? `Saving ${progress.done} / ${progress.total}` : "Save batch"}
                        </button>
                        {pending.length > 0 && (
                          <button className="secondary" onClick={cancelBatch} disabled={uploading}>
                            <X size={17} />
                            Cancel
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        {running ? (
                          <>
                            <button className="primary" disabled aria-live="polite">
                              <LoaderCircle className="spinning" size={17} />
                              {`Generating · ${settled.length} of ${tasks.length}`}
                              {inflight.length ? ` · ${inflight.length} in progress` : ""}
                            </button>
                            <button
                              className="secondary"
                              onClick={() => void runAction("pause")}
                              disabled={acting}
                            >
                              <Pause size={17} />
                              Pause
                            </button>
                          </>
                        ) : (
                          <button
                            className="primary"
                            onClick={() =>
                              void (failed.length && !queued.length ? runAction("retry") : start())
                            }
                            disabled={acting || unmatched > 0 || (!queued.length && !failed.length)}
                          >
                            {acting ? (
                              <LoaderCircle className="spinning" size={17} />
                            ) : engine.configured ? (
                              failed.length && !queued.length ? (
                                <RotateCcw size={17} />
                              ) : (
                                <Play size={17} />
                              )
                            ) : (
                              <KeyRound size={17} />
                            )}
                            {engine.configured ||
                            engine.openai !== "none" ||
                            engine.google !== "none" ||
                            engine.fal !== "none"
                              ? startLabel
                              : "Connect & generate"}
                          </button>
                        )}
                        <button
                          className="secondary"
                          onClick={() => void downloadZip()}
                          disabled={!ready.length || exporting}
                        >
                          {exporting ? (
                            <LoaderCircle className="spinning" size={17} />
                          ) : (
                            <Download size={17} />
                          )}
                          {exportDone
                            ? `Preparing ${exportDone[0]} of ${exportDone[1]}…`
                            : exporting
                              ? "Packing ZIP…"
                              : "Download ZIP"}
                        </button>
                        <button
                          className="secondary danger"
                          onClick={() => void deleteBatch()}
                          disabled={active || acting}
                          aria-label="Delete batch"
                        >
                          <Trash2 size={17} />
                        </button>
                      </>
                    )}
                  </div>
                </footer>
              </section>
            </div>
          </>
        )}
      </main>

      <Suspense fallback={null}>
        <ConnectionDialog
          open={!!connection}
          drive={connection === "drive"}
          driveOn={!!drive?.connected && !drive.error}
          admin={user.role === "admin"}
          engine={engine}
          onClose={() => {
            setConnection(false);
            setDriveChanged((n) => n + 1);
          }}
          onChanged={async () => {
            await loadState();
            await loadModels();
          }}
        />
        <ReviewDialog
          task={selected}
          source={selectedSource}
          busy={acting}
          originalUrl={selected ? sourceUrl(selected.source, "original") : ""}
          resultUrl={selected ? outputUrl(selected) : ""}
          position={
            selectedIndex >= 0 ? { index: selectedIndex, total: reviewable.length } : undefined
          }
          onClose={() => setSelected(null)}
          onRevise={revise}
          onMatchShoes={
            selected?.output && isFootwear(viewConfig.mode)
              ? () =>
                  void revise(
                    matchShoesEdit(
                      selected.qa ? (JSON.parse(selected.qa) as QA).differences : undefined,
                    ),
                  )
              : undefined
          }
          onDownload={selected?.output ? () => void downloadOne(selected) : undefined}
          onDownloadSet={
            selected?.output &&
            ready.filter(
              (x) =>
                setKey(sources.find((y) => y.id === x.source)?.name ?? "") ===
                setKey(sources.find((y) => y.id === selected.source)?.name ?? ""),
            ).length > 1
              ? () => void downloadSet(selected)
              : undefined
          }
          onSaveLook={
            selected?.brief && usesBuilder(viewConfig.mode)
              ? () => void saveLook(selected)
              : undefined
          }
          onApprove={
            selected?.output && (selected.status === "ready" || selected.status === "review")
              ? () =>
                  void approveTasks([selected.id])
                    .then(() => goNext?.())
                    .catch((e) => toast.error((e as Error).message))
              : undefined
          }
          onVideo={
            selected?.output
              ? () => {
                  // One dialog at a time: the image dialog would block the clicks of the other.
                  setClips([selected]);
                  setSelected(null);
                }
              : undefined
          }
          onPrev={goPrev}
          onNext={goNext}
        />
        {clips && batch && (
          <VideoDialog
            items={clips.map((t) => {
              const src = sources.find((x) => x.id === t.source);
              return {
                batch: batch.id,
                id: t.id,
                name: src?.name ?? "",
                skill: usesBuilder(viewConfig.mode) ? (src?.skill ?? viewConfig.skill) : null,
              };
            })}
            skillTitle={(id) => skills.find((x) => x.id === id)?.title ?? id ?? ""}
            onClose={() => setClips(null)}
            onConnect={() => {
              setClips(null);
              setSelected(null);
              setPage("video");
            }}
            onStarted={() => {
              setClips(null);
              setSelected(null);
              setSelection(new Set());
              setPage("video");
            }}
          />
        )}
      </Suspense>
    </div>
  );
}
