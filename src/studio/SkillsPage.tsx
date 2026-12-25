import { Suspense, lazy, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { BABY_POSE_LABEL, babyLibrary } from "@shared/baby";
import {
  BABY_POSES,
  isBaby,
  isFootwear,
  isNoPrompt,
  modeNumber,
  usesBuilder,
} from "@shared/config";
import { footOutfits, footScenes } from "@shared/footwear";
import type { MoodBoardInfo, SkillInfo } from "@shared/types";
import type { ModeInfo } from "./constants";
import CollectionPicker, { BABY_TEXTS, FOOTWEAR_TEXTS } from "./CollectionPicker";

const LooksLibrary = lazy(() => import("./LooksLibrary"));
const ReferenceLibrary = lazy(() => import("./ReferenceLibrary"));
const FootwearBackgrounds = lazy(() => import("./FootwearBackgrounds"));

/** The production approaches. Opening one shows the looks or reference photos it works with. */
export default function SkillsPage({
  modes,
  open,
  onOpen,
  onStart,
  skills,
  moodBoard,
  admin,
  onSaved,
}: {
  modes: ModeInfo[];
  /** The approach being looked at, or null for the overview. */
  open: ModeInfo["id"] | null;
  onOpen: (id: ModeInfo["id"] | null) => void;
  /** Starts a new batch with this approach. */
  onStart: (id: ModeInfo["id"]) => void;
  skills: SkillInfo[];
  moodBoard: MoodBoardInfo | null;
  admin: boolean;
  onSaved: (skills: SkillInfo[], id?: string) => void;
}) {
  const [collection, setCollection] = useState("");
  const [category, setCategory] = useState("");
  const mode = modes.find((m) => m.id === open);

  if (!mode)
    return (
      <div className="nx nx-enter">
        <div className="nx-head">
          <h1>Skills</h1>
        </div>
        <div className="modes modes-large">
          {modes.map((m) => (
            <button key={m.id} type="button" className="mode-card" onClick={() => onOpen(m.id)}>
              <div className="mode-top">
                <m.icon size={23} />
              </div>
              <strong>{m.title}</strong>
              <span>{m.caption}</span>
              <img
                className="mode-thumb"
                src={`/modes/${m.id}.jpg`}
                alt=""
                loading="lazy"
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
              <div className="mode-number">{modeNumber(m.id)}</div>
            </button>
          ))}
        </div>
      </div>
    );

  const looks = usesBuilder(mode.id);
  const photos = isBaby(mode.id) || isFootwear(mode.id) || isNoPrompt(mode.id);
  return (
    <div className="nx nx-enter" key={mode.id}>
      <div className="nx-head">
        <div>
          <button className="nx-btn nx-sm nx-back" onClick={() => onOpen(null)}>
            <ArrowLeft size={14} /> All skills
          </button>
          <h1>{mode.title}</h1>
          <p>{mode.caption}</p>
        </div>
        <div className="nx-right">
          <button className="nx-btn nx-primary" onClick={() => onStart(mode.id)}>
            Start a batch with this skill
          </button>
        </div>
      </div>
      <Suspense fallback={null}>
        {mode.id === "7" && !moodBoard?.hidden && (
          <section className="nx-photos">
            <ReferenceLibrary skill="zaid" title={moodBoard?.title ?? "Mood board"} />
          </section>
        )}
        {looks && <LooksLibrary skills={skills} admin={admin} onSaved={onSaved} />}
        {isNoPrompt(mode.id) && (
          <>
            <section className="nx-photos">
              <ReferenceLibrary skill="np-bg" title="Backgrounds" />
            </section>
            <section className="nx-photos">
              <ReferenceLibrary skill="np-pose" title="Poses" />
            </section>
          </>
        )}
        {isBaby(mode.id) && (
          <>
            <section className="nx-photos nx-narrow">
              <CollectionPicker
                texts={BABY_TEXTS}
                value={collection}
                locked={false}
                onChange={setCollection}
              />
            </section>
            {BABY_POSES.map((p) => (
              <section className="nx-photos" key={babyLibrary(p, collection)}>
                <ReferenceLibrary
                  skill={babyLibrary(p, collection)}
                  title={`${BABY_POSE_LABEL[p]} baby`}
                  genders={[]}
                />
              </section>
            ))}
          </>
        )}
        {isFootwear(mode.id) && (
          <>
            <section className="nx-photos nx-narrow">
              <CollectionPicker
                texts={FOOTWEAR_TEXTS}
                value={category}
                locked={false}
                onChange={setCategory}
              />
            </section>
            {category && (
              <div key={category} className="nx-photo-list">
                <section className="nx-photos">
                  <ReferenceLibrary skill={footOutfits(category)} title="Outfits" />
                </section>
                <section className="nx-photos">
                  <ReferenceLibrary skill={footScenes(category)} title="Model scenes" />
                </section>
                <section className="nx-photos">
                  <FootwearBackgrounds category={category} />
                </section>
              </div>
            )}
          </>
        )}
      </Suspense>
      {!looks && !photos && (
        <div className="nx-empty">
          This skill has no reference photos. Its settings are chosen when you start a batch.
        </div>
      )}
    </div>
  );
}
