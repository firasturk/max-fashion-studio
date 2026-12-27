import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, ChevronDown, FolderOpen, Upload, X } from "lucide-react";
import { isCampaignShot } from "@shared/paths";
import { filesFromDrop, filesFromInput, type PickedFile } from "@/lib/files";
import type { SkillInfo, Source, Task } from "@shared/types";
import Picker from "./Picker";
import ReferenceSlots from "./ReferenceSlots";
import {
  MAX_DETAIL_PHOTOS,
  parseRefPicks,
  pickKey,
  picksReferences,
  usesDetailPhotos,
  type RefPicks,
} from "@shared/references";
import { MAX_EXTRA_ANGLES, arrangeShoes, changeShoeRole } from "@shared/footwear";
import { isBaby, isFootwear, type BabyGender, type Config } from "@shared/config";
import {
  expectedImages,
  isNotFlatLay,
  outfitKey,
  outfitLabel,
  placePicked,
  type OutfitPlace,
} from "@shared/baby";

export interface Pending {
  file: File;
  /** Relative path inside the batch, e.g. `Denim/MAX_001.jpg` for folder uploads. */
  name: string;
  url: string;
  /** part: Creative direction and Footwear, a photo that only shows more of the product. */
  role: "lead" | "part" | "supporting";
  /** Creative direction: a folder photo that is not _01 or _02; it is only saved when used. */
  extra?: boolean;
  /** AI Baby: which baby of the product wears it (1 when not set). */
  baby?: number;
  /** AI Baby: the studio is still looking at this photo. */
  sorting?: boolean;
  /** Changed by hand: automatic sorting leaves it alone. */
  touched?: boolean;
  /** Footwear: the role the AI chose, to go back to. */
  chosen?: Pending["role"];
  /** Role and baby this photo is uploaded with, kept for a retry. */
  placed?: OutfitPlace;
  /** AI Baby: the baby number the studio suggested, to go back to. */
  sortedBaby?: number;
  /** AI Baby: name of the photo that already shows an identical item. */
  sameAs?: string;
  /** AI Baby: the product is a pack or a set. */
  pack?: boolean;
}

export default function SourcesTab({
  batchOpen,
  config,
  sources,
  pending,
  uploading,
  batchName,
  sourceUrl,
  onFiles,
  folderPicker,
  onRemove,
  onRole,
  onRoles,
  onRoleList,
  onBaby,
  onPack,
  genders = {},
  onGender,
  onBatchName,
  tasks = [],
  refPicks = {},
  onRefPick,
  onDetail,
  skills = [],
  moodBoardHidden = false,
  moodBoardTitle,
  canAssignSkill = false,
  onAssignSkill,
}: {
  batchOpen: boolean;
  config: Config;
  sources: Source[];
  pending: Pending[];
  uploading: boolean;
  batchName: string;
  sourceUrl: (id: string) => string;
  onFiles: (files: PickedFile[], root?: string | null) => void;
  /** Filled with a way to open the folder picker from elsewhere on the page. */
  folderPicker?: React.RefObject<(() => void) | null>;
  onRemove: (url: string) => void;
  onRole: (url: string, role: Pending["role"]) => void;
  onRoles: (urls: string[], role: "lead" | "supporting") => void;
  /** Footwear: the role of every photo in `pending`, after a change by hand. */
  onRoleList: (roles: Pending["role"][]) => void;
  /** AI Baby: choose which baby wears a photo. */
  onBaby?: (url: string, baby: number) => void;
  /** AI Baby: a product is a pack or set, or a normal product. */
  onPack?: (key: string, pack: boolean) => void;
  /** AI Baby: products with their own boy or girl choice, by outfit key. */
  genders?: Record<string, BabyGender>;
  /** Null follows the batch again. */
  onGender?: (key: string, gender: BabyGender | null) => void;
  /** Images of the saved batch: a reference is fixed once its image is made. */
  tasks?: Task[];
  /** Reference photos chosen before saving, by product key. */
  refPicks?: Record<string, RefPicks>;
  /** Chooses the reference of one image; left out while nothing may change. `id` is a saved photo. */
  onRefPick?: (key: string, card: number, ref: string | null, id?: string) => Promise<void> | void;
  /** Saved Creative direction batch: use a photo for outfit detail, or not. */
  onDetail?: (id: string, used: boolean) => void;
  /** Skills offered per photo in a saved Zaid creative direction batch. */
  skills?: SkillInfo[];
  /** The Mood board entry is hidden: it is not offered for assignment. */
  moodBoardHidden?: boolean;
  moodBoardTitle?: string;
  canAssignSkill?: boolean;
  onAssignSkill?: (ids: string[], skill: string | null) => Promise<void>;
  onBatchName: (name: string) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!folderPicker) return;
    folderPicker.current = () => folderInput.current?.click();
    return () => {
      folderPicker.current = null;
    };
  }, [folderPicker]);
  const PAGE = 48;
  const [limit, setLimit] = useState(PAGE);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const toggleFolder = (dir: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(dir)) n.delete(dir);
      else n.add(dir);
      return n;
    });
  const NO_FOLDER = "Loose photos";
  const dirOf = (name: string) => name.split("/").slice(0, -1).join("/") || NO_FOLDER;
  /** Items grouped by folder, folders in name order, loose photos last, files in name order. */
  function groupBy<T>(items: T[], name: (t: T) => string): [string, T[]][] {
    const map = new Map<string, T[]>();
    for (const it of items) {
      const d = dirOf(name(it));
      map.set(d, [...(map.get(d) ?? []), it]);
    }
    const compare = new Intl.Collator(undefined, { numeric: true }).compare;
    return [...map.entries()]
      .sort(([a], [b]) => (a === NO_FOLDER ? 1 : b === NO_FOLDER ? -1 : compare(a, b)))
      .map(([d, list]) => [d, [...list].sort((x, y) => compare(name(x), name(y)))]);
  }
  const visiblePending = pending.slice(0, limit);
  const pendingGroups = groupBy(visiblePending, (p) => p.name);
  const sourceGroups = groupBy(sources.slice(0, limit), (s) => s.name);
  // Saved batch, Zaid creative direction: pick photos and send them to another skill.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [assignTo, setAssignTo] = useState(moodBoardHidden ? (skills[0]?.id ?? "zaid") : "zaid");
  const [assigning, setAssigning] = useState(false);
  const skillChoices = [...(moodBoardHidden ? [] : ["zaid"]), ...skills.map((s) => s.id)];
  const skillTitle = (id: string | null | undefined) =>
    !id || id === "zaid"
      ? (moodBoardTitle ?? "Mood board")
      : (skills.find((s) => s.id === id)?.title ?? id);
  async function assignPicked() {
    if (!onAssignSkill || !picked.size) return;
    setAssigning(true);
    try {
      await onAssignSkill([...picked], assignTo === "zaid" ? null : assignTo);
      toast.success(
        `${picked.size} photo${picked.size === 1 ? "" : "s"} now use ${skillTitle(assignTo)}.`,
      );
      setPicked(new Set());
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setAssigning(false);
    }
  }
  const visibleSources = sources.slice(0, limit);
  const hiddenCount = batchOpen
    ? sources.length - visibleSources.length
    : pending.length - visiblePending.length;
  const leads = pending.filter((p) => p.role === "lead").length;
  // Zaid creative direction: the N key clears every selected photo (nothing selected for generation).
  const clearAll = config.mode === "7" && !batchOpen && !uploading && leads > 0;
  useEffect(() => {
    if (!clearAll) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== "n" && e.key !== "N") return;
      e.preventDefault();
      onRoles(
        pending.map((p) => p.url),
        "supporting",
      );
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clearAll, pending, onRoles]);
  const baby = isBaby(config.mode);
  const footwear = isFootwear(config.mode);
  const details = usesDetailPhotos(config.mode);
  const looking = details && pending.some((p) => p.sorting);
  /** The reference choices of the products in one folder. */
  function referenceRows(names: string[]) {
    if (!picksReferences(config.mode)) return null;
    const keys = [...new Set(names.map((n) => pickKey(config, n)))];
    return keys.map((key) => {
      const label = outfitLabel(names.find((n) => pickKey(config, n) === key)!);
      if (batchOpen) {
        const leads = sources.filter((s) => s.role === "lead" && pickKey(config, s.name) === key);
        if (!leads.length) return null;
        const ids = new Set(leads.map((s) => s.id));
        return (
          <ReferenceSlots
            key={key}
            config={config}
            label={label}
            skill={leads[0].skill}
            babies={leads.map((s) => s.baby)}
            picks={parseRefPicks(leads.find((s) => s.ref_picks)?.ref_picks)}
            made={tasks
              .filter((t) => ids.has(t.source) && (!!t.output || t.status === "processing"))
              .map((t) => t.card)}
            onPick={onRefPick && ((card, ref) => onRefPick(key, card, ref, leads[0].id))}
          />
        );
      }
      const mine = pending.filter((p) => pickKey(config, p.name) === key);
      if (mine.some((p) => p.sorting)) return null;
      const leads = mine.filter((p) => (baby ? placeOf.get(p.url) : p)?.role === "lead");
      if (!leads.length) return null;
      return (
        <ReferenceSlots
          key={key}
          config={config}
          label={label}
          babies={leads.map((p) => placeOf.get(p.url)?.baby)}
          picks={refPicks[key] ?? {}}
          made={[]}
          onPick={uploading || !onRefPick ? undefined : (card, ref) => onRefPick(key, card, ref)}
        />
      );
    });
  }
  const DETAIL_LIMIT = `At most ${MAX_DETAIL_PHOTOS} detail photos per product.`;
  /** Creative direction: main photo, outfit detail or not used. */
  function changeRole(p: Pending, role: Pending["role"]) {
    const key = pickKey(config, p.name);
    const used = pending.filter((x) => x.role === "part" && pickKey(config, x.name) === key);
    if (role === "part" && used.length >= MAX_DETAIL_PHOTOS) return void toast.error(DETAIL_LIMIT);
    onRole(p.url, role);
  }
  /** "All" selects the usual photos: extra folder photos would each add paid images. */
  const usual = (list: Pending[]) => list.filter((p) => !p.extra).map((p) => p.url);
  const shoeSorting = footwear && pending.some((p) => p.sorting);
  /** Footwear: a pair keeps one main photo, so a change can move the other photos of the pair. */
  function changeShoe(p: Pending, role: Pending["role"]) {
    const roles = changeShoeRole(pending, pending.indexOf(p), role);
    if (roles) onRoleList(roles);
    else toast.error(`At most ${MAX_EXTRA_ANGLES} detail photos per pair.`);
  }
  /** Footwear: "All" goes back to what the AI chose. */
  function allShoes(list: Pending[]) {
    const wanted = new Set(list);
    onRoleList(
      arrangeShoes(
        pending.map((p) => ({
          name: p.name,
          role: wanted.has(p)
            ? (p.chosen ?? (isNotFlatLay(p.name) ? "supporting" : "lead"))
            : p.role,
        })),
      ),
    );
  }
  const used = (list: Pending[]) => list.filter((p) => p.role !== "supporting").length;
  const expected = expectedImages(config, pending);
  // AI Baby: the baby of every photo, and the products that have more than one (packs and sets).
  const places = baby ? placePicked(pending, config.babyOutfit) : [];
  const babies = places.filter((p) => p.role === "lead").length;
  const sorting = baby && pending.some((p) => p.sorting);
  const placeOf = new Map(places.map((p, i) => [pending[i].url, p]));
  /** Packs and sets, also with one baby: their results are named _1_1, _1_2... */
  const packs = new Set(
    pending
      .filter((p, i) => baby && (p.pack || places[i].baby))
      .map((p) => outfitKey(p.name, config.babyOutfit)),
  );
  const sameProduct = (p: Pending) =>
    pending.filter(
      (x) =>
        x.role === "lead" &&
        outfitKey(x.name, config.babyOutfit) === outfitKey(p.name, config.babyOutfit),
    );
  /** The photo a product's results are named after: the first one of baby 1. */
  const firstOf = (p: Pending) =>
    sameProduct(p).find((x) => {
      const at = placeOf.get(x.url);
      return at?.role === "lead" && (at.baby ?? 1) === 1;
    })?.name ?? p.name;
  /** The stored numbers of the babies in use; people see them as Baby 1, 2, 3 without gaps. */
  const babyNumbers = (p: Pending) =>
    [...new Set(sameProduct(p).map((x) => x.baby ?? 1))].sort((a, b) => a - b);
  /** The number of a new baby: free in the whole product, unticked photos included. */
  const newBaby = (p: Pending) => {
    const key = outfitKey(p.name, config.babyOutfit);
    const all = pending.filter((x) => outfitKey(x.name, config.babyOutfit) === key);
    return Math.max(...all.map((x) => x.baby ?? 1)) + 1;
  };
  /** The shot part of a file name: `170534307_01.jpg` is 01. */
  const shotLabel = (name: string) =>
    (name.split("/").pop() ?? name)
      .replace(/\.[^.]+$/, "")
      .replace(new RegExp(`^${outfitLabel(name)}[\\s_-]+(?=.)`), "");
  const NOTHING = "Nothing selected: tick at least one photo";
  /** "3 babies · 9 identical", for the products of one folder. */
  function productNote(list: Pending[]): string {
    if (list.some((p) => p.sorting)) return "Sorting the photos…";
    const count = list.filter((p) => placeOf.get(p.url)?.role === "lead").length;
    if (!count) return NOTHING;
    const spare = list.filter((p) => p.sameAs && p.role !== "lead").length;
    const total = `${count} ${count === 1 ? "baby" : "babies"}`;
    return spare ? `${total} · ${spare} identical` : total;
  }
  const packPick = (key: string, label: string) => (
    <label className="baby-pick">
      <select
        aria-label={`Kind of product ${label}`}
        value={packs.has(key) ? "pack" : "normal"}
        disabled={uploading}
        onChange={(e) => onPack?.(key, e.target.value === "pack")}
      >
        <option value="normal">Normal product</option>
        <option value="pack">Pack or set</option>
      </select>
    </label>
  );
  const productsOf = (list: Pending[]) => [
    ...new Set(list.map((p) => outfitKey(p.name, config.babyOutfit))),
  ];
  const genderWord = (g: BabyGender | undefined) =>
    g === "boy" ? "Boy" : g === "girl" ? "Girl" : "Auto";
  /** Boy or girl for one product: beside the folder name, or on its first photo in a mixed folder. */
  const genderPick = (key: string, label: string) => (
    <label className="baby-pick">
      Boy or girl
      <select
        aria-label={`Boy or girl for ${label}`}
        value={genders[key] ?? ""}
        disabled={uploading}
        onChange={(e) => onGender?.(key, (e.target.value || null) as BabyGender | null)}
      >
        <option value="">Same as batch ({genderWord(config.babyGender)})</option>
        <option value="auto">Auto</option>
        <option value="boy">Boy</option>
        <option value="girl">Girl</option>
      </select>
    </label>
  );
  const folders = new Set(
    pending.map((p) => p.name.split("/").slice(0, -1).join("/")).filter(Boolean),
  );

  return (
    <>
      {!batchOpen && (
        <>
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            hidden
            onChange={(e) => {
              onFiles(filesFromInput(e.target.files).files);
              e.target.value = "";
            }}
          />
          <input
            ref={folderInput}
            type="file"
            hidden
            // @ts-expect-error non-standard attribute understood by Chromium, Safari and Firefox
            webkitdirectory=""
            directory=""
            multiple
            onChange={(e) => {
              const { files, root } = filesFromInput(e.target.files);
              onFiles(files, root);
              e.target.value = "";
              if (!files.length) return;
              // The browser's folder dialog returns one folder at a time; chain picks in one click each.
              const first = files[0].path.split("/")[0];
              const folders = new Set(files.map((f) => f.path.split("/")[0])).size;
              toast(folders > 1 ? `${folders} folders added.` : `Folder "${first}" added.`, {
                description: "Add another folder to the same batch?",
                duration: 8000,
                action: {
                  label: "Add another folder",
                  onClick: () => folderInput.current?.click(),
                },
              });
            }}
          />
          <div
            className={`dropzone ${pending.length ? "compact" : ""}`}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (uploading) return;
              void filesFromDrop(e.dataTransfer).then(onFiles);
            }}
          >
            <div className="upload-icon">
              <Upload size={28} />
            </div>
            <h3>
              {pending.length
                ? "Add more photographs or folders"
                : "Drop your collection or a whole folder here"}
            </h3>
            <p>
              Folder names are kept in the export. To add many product folders at once, pick the
              folder that contains them, or drag them all in together. Up to 12 MB per image.
            </p>
            <div className="footer-actions">
              <button
                className="secondary"
                disabled={uploading}
                onClick={() => fileInput.current?.click()}
              >
                <Upload size={16} /> Browse images
              </button>
              <button
                className="secondary"
                disabled={uploading}
                onClick={() => folderInput.current?.click()}
              >
                <FolderOpen size={16} /> Upload folders
              </button>
            </div>
          </div>
          {pending.length > 0 && (
            <div className="batch-name">
              <label htmlFor="batch-name">Batch name</label>
              <input
                id="batch-name"
                placeholder="Spring collection"
                value={batchName}
                disabled={uploading}
                onChange={(e) => onBatchName(e.target.value)}
              />
              <span>
                {pending.length} originals
                {folders.size
                  ? ` in ${folders.size} folder${folders.size > 1 ? "s" : ""}`
                  : ""} · {footwear ? `${used(pending)} used` : `${leads} selected`} · {expected} AI
                results
              </span>
            </div>
          )}
        </>
      )}
      {!batchOpen && pending.length > 0 && (
        <div className="selection-bar">
          <span>
            <strong>{footwear ? used(pending) : leads}</strong> of {pending.length} photos{" "}
            {footwear ? "used" : "selected"}
            {baby
              ? sorting
                ? " · sorting the photos into babies…"
                : ` · ${babies} ${babies === 1 ? "baby" : "babies"}. Check the ticks and the baby numbers before saving.`
              : looking
                ? " for generation · looking for outfit details…"
                : footwear
                  ? shoeSorting
                    ? " · choosing the main photo and the details…"
                    : ` · ${leads} ${leads === 1 ? "pair" : "pairs"} of shoes`
                  : " for generation"}
          </span>
          <div className="selection-actions">
            <button
              className="text-button"
              disabled={uploading || sorting || looking || shoeSorting || leads === pending.length}
              onClick={() => (footwear ? allShoes(pending) : onRoles(usual(pending), "lead"))}
            >
              Select all
            </button>
            <button
              className="text-button"
              disabled={uploading || sorting || looking || shoeSorting || leads === 0}
              onClick={() =>
                onRoles(
                  pending.map((p) => p.url),
                  "supporting",
                )
              }
            >
              Clear{config.mode === "7" && <kbd className="key-hint">N</kbd>}
            </button>
          </div>
        </div>
      )}
      {batchOpen && canAssignSkill && (
        <div className="selection-bar skill-assign">
          <span>
            <strong>{picked.size}</strong> of {sources.length} photos selected
          </span>
          <div className="selection-actions">
            <button
              className="text-button"
              disabled={assigning || picked.size === sources.length}
              onClick={() => setPicked(new Set(sources.map((s) => s.id)))}
            >
              Select all
            </button>
            <button
              className="text-button"
              disabled={assigning || picked.size === 0}
              onClick={() => setPicked(new Set())}
            >
              Clear
            </button>
            <Picker
              value={assignTo}
              label="Look for the selected photos"
              disabled={assigning}
              items={skillChoices}
              render={skillTitle}
              onChange={setAssignTo}
            />
            <button
              type="button"
              className="primary"
              disabled={assigning || picked.size === 0}
              onClick={() => void assignPicked()}
            >
              Use this look
            </button>
          </div>
        </div>
      )}
      {batchOpen
        ? sourceGroups.map(([dir, list]) => (
            <section className="folder-group" key={dir}>
              {sourceGroups.length > 1 || dir !== NO_FOLDER ? (
                <header className="folder-head">
                  <button type="button" className="folder-toggle" onClick={() => toggleFolder(dir)}>
                    <ChevronDown size={15} className={collapsed.has(dir) ? "closed" : ""} />
                    <FolderOpen size={15} />
                    <strong title={dir}>{dir}</strong>
                    <span>
                      {list.length} photo{list.length === 1 ? "" : "s"} ·{" "}
                      {list.filter((x) => x.role !== "supporting").length}{" "}
                      {baby || footwear ? "used" : "generated"}
                    </span>
                  </button>
                </header>
              ) : null}
              {!collapsed.has(dir) && referenceRows(list.map((s) => s.name))}
              {!collapsed.has(dir) && (
                <div className="image-grid">
                  {list.map((s) => (
                    <article
                      className={`image-card ${s.role === "supporting" ? "skipped" : ""}`}
                      key={s.id}
                    >
                      <div className="photo-frame">
                        <img src={sourceUrl(s.id)} alt={s.name} loading="lazy" />
                        <span className="image-label">ORIGINAL</span>
                        {canAssignSkill && (
                          <label className="select-box" title="Select this photo">
                            <input
                              type="checkbox"
                              checked={picked.has(s.id)}
                              onChange={(e) =>
                                setPicked((p) => {
                                  const n = new Set(p);
                                  if (e.target.checked) n.add(s.id);
                                  else n.delete(s.id);
                                  return n;
                                })
                              }
                            />
                            <span>
                              <Check size={14} />
                            </span>
                          </label>
                        )}
                      </div>
                      <div className="image-info">
                        <strong title={s.name}>{s.name.split("/").pop()}</strong>
                        <span>
                          {s.role === "supporting"
                            ? baby || footwear || (details && !isCampaignShot(s.name))
                              ? "Not used"
                              : "Kept original only"
                            : baby
                              ? s.baby
                                ? `Worn by baby ${s.baby}`
                                : "Used for the outfit"
                              : s.role === "part"
                                ? details
                                  ? "Outfit detail"
                                  : "Shoe detail"
                                : footwear
                                  ? "Main photo"
                                  : "Generated"}
                          {baby && s.role !== "supporting" && s.gender
                            ? ` · ${genderWord(s.gender)}`
                            : ""}
                          {canAssignSkill &&
                            s.role === "lead" &&
                            ` · ${skillTitle(s.skill ?? config.skill)}`}
                        </span>
                        {(details || footwear) && s.role !== "lead" && onDetail && (
                          <label className="baby-pick">
                            <select
                              aria-label={`Use of ${s.name.split("/").pop()}`}
                              value={s.role}
                              onChange={(e) => onDetail(s.id, e.target.value === "part")}
                            >
                              <option value="part">
                                {footwear ? "Shoe detail" : "Outfit detail"}
                              </option>
                              <option value="supporting">Not used</option>
                            </select>
                          </label>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          ))
        : pendingGroups.map(([dir, list]) => {
            const urls = list.map((p) => p.url);
            const picked = footwear ? used(list) : list.filter((p) => p.role === "lead").length;
            const open = !collapsed.has(dir);
            const products = baby ? productsOf(list) : [];
            return (
              <section className="folder-group" key={dir}>
                <header className="folder-head">
                  <button type="button" className="folder-toggle" onClick={() => toggleFolder(dir)}>
                    <ChevronDown size={15} className={open ? "" : "closed"} />
                    <FolderOpen size={15} />
                    <strong title={dir}>{dir}</strong>
                    <span>
                      {picked} of {list.length} {footwear ? "used" : "selected"}
                    </span>
                    {baby && productNote(list) && (
                      <span className={`baby-note ${productNote(list) === NOTHING ? "none" : ""}`}>
                        {productNote(list)}
                      </span>
                    )}
                  </button>
                  {products.length === 1 && !list.some((p) => p.sorting) && (
                    <div className="baby-picks">
                      {packPick(products[0], dir)}
                      {genderPick(products[0], dir)}
                    </div>
                  )}
                  <div className="selection-actions">
                    <button
                      className="text-button"
                      disabled={uploading || picked === list.length || list.some((p) => p.sorting)}
                      onClick={() => (footwear ? allShoes(list) : onRoles(usual(list), "lead"))}
                    >
                      All
                    </button>
                    <button
                      className="text-button"
                      disabled={uploading || picked === 0 || list.some((p) => p.sorting)}
                      onClick={() => onRoles(urls, "supporting")}
                    >
                      None
                    </button>
                  </div>
                </header>
                {open && referenceRows(list.map((p) => p.name))}
                {open && (
                  <div className="image-grid">
                    {list.map((p) => {
                      const on = p.role === "lead" || (footwear && p.role === "part");
                      return (
                        <article
                          className={`image-card ${p.role === "supporting" ? "skipped" : ""}`}
                          key={p.url}
                        >
                          <div className="photo-frame">
                            <img src={p.url} alt={p.name} />
                            <label
                              className="select-box"
                              title={
                                footwear
                                  ? on
                                    ? "Used"
                                    : "Not used"
                                  : on
                                    ? "Selected for generation"
                                    : "Not generated"
                              }
                            >
                              <input
                                type="checkbox"
                                checked={on}
                                // A click while the photos are being sorted would undo the choice.
                                disabled={uploading || p.sorting}
                                onChange={(e) =>
                                  footwear
                                    ? changeShoe(p, e.target.checked ? "part" : "supporting")
                                    : onRole(p.url, e.target.checked ? "lead" : "supporting")
                                }
                              />
                              <span>{on && <Check size={14} />}</span>
                            </label>
                            <button
                              className="remove-image"
                              aria-label={`Remove ${p.name}`}
                              disabled={uploading || p.sorting}
                              onClick={() => onRemove(p.url)}
                            >
                              <X size={14} />
                            </button>
                            <span className="image-label">
                              {details || footwear
                                ? p.role === "lead"
                                  ? "MAIN PHOTO"
                                  : p.role === "part"
                                    ? footwear
                                      ? "SHOE DETAIL"
                                      : "OUTFIT DETAIL"
                                    : "NOT USED"
                                : baby
                                  ? on
                                    ? "USE"
                                    : "NOT USED"
                                  : on
                                    ? "GENERATE"
                                    : "ORIGINAL ONLY"}
                            </span>
                          </div>
                          <div className="image-info">
                            <strong title={p.name}>{p.name.split("/").pop()}</strong>
                            <span>
                              {baby
                                ? p.sorting
                                  ? "Looking at this photo…"
                                  : on
                                    ? `Result ${outfitLabel(firstOf(p))}_${placeOf.get(p.url)?.baby ? `1_${placeOf.get(p.url)?.baby}` : "0_1"}`
                                    : p.sameAs
                                      ? `Same as ${shotLabel(p.sameAs)}`
                                      : "Not used"
                                : footwear
                                  ? p.sorting
                                    ? "Looking at this photo…"
                                    : p.role === "lead"
                                      ? `Results ${outfitLabel(p.name)}_0_1 and _0_2`
                                      : on
                                        ? "Shows more of the shoes"
                                        : "Not used"
                                  : details && p.sorting
                                    ? "Looking at this photo…"
                                    : p.role === "part"
                                      ? "Shows more of the outfit"
                                      : on
                                        ? "Selected for generation"
                                        : p.extra
                                          ? "Not used"
                                          : "Kept in export, not generated"}
                            </span>
                            {(details || footwear) && !p.sorting && (
                              <label className="baby-pick">
                                <select
                                  aria-label={`Use of ${p.name.split("/").pop()}`}
                                  value={p.role}
                                  disabled={uploading}
                                  onChange={(e) =>
                                    (footwear ? changeShoe : changeRole)(
                                      p,
                                      e.target.value as Pending["role"],
                                    )
                                  }
                                >
                                  <option value="lead">Main photo</option>
                                  <option value="part">
                                    {footwear ? "Shoe detail" : "Outfit detail"}
                                  </option>
                                  <option value="supporting">Not used</option>
                                </select>
                              </label>
                            )}
                            {baby && on && !p.sorting && (
                              <label className="baby-pick">
                                Worn by
                                <select
                                  aria-label={`Baby wearing ${p.name.split("/").pop()}`}
                                  value={babyNumbers(p).indexOf(p.baby ?? 1) + 1}
                                  disabled={uploading}
                                  onChange={(e) =>
                                    onBaby?.(
                                      p.url,
                                      babyNumbers(p)[Number(e.target.value) - 1] ?? newBaby(p),
                                    )
                                  }
                                >
                                  {[...babyNumbers(p), 0]
                                    .map((_, i) => i + 1)
                                    .map((n) => (
                                      <option key={n} value={n}>
                                        Baby {n}
                                      </option>
                                    ))}
                                </select>
                              </label>
                            )}
                            {products.length > 1 && on && !p.sorting && firstOf(p) === p.name && (
                              <>
                                {packPick(
                                  outfitKey(p.name, config.babyOutfit),
                                  outfitLabel(p.name),
                                )}
                                {genderPick(
                                  outfitKey(p.name, config.babyOutfit),
                                  outfitLabel(p.name),
                                )}
                              </>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
      {hiddenCount > 0 && (
        <div className="show-more">
          <span>{hiddenCount} more not shown</span>
          <button className="secondary" onClick={() => setLimit((l) => l + PAGE * 2)}>
            Show more
          </button>
          <button className="text-button" onClick={() => setLimit(Number.MAX_SAFE_INTEGER)}>
            Show all
          </button>
        </div>
      )}
      {batchOpen && sources.length === 0 && (
        <div className="empty-results">
          <Upload size={28} />
          <h3>No originals in this batch</h3>
          <p>Create a new batch to upload your photographs.</p>
        </div>
      )}
    </>
  );
}
