import type { MoodBoardInfo, SkillInfo } from "@shared/types";

/** Creative direction's own look, built from its mood board. The campaigns never use it. */
export const MOOD_BOARD_ID = "zaid";

/** The mood board as one more entry in a list of looks. */
export function moodBoardLook(
  info: MoodBoardInfo | null,
  direction: string,
  thumb: string | undefined,
): SkillInfo {
  return {
    id: MOOD_BOARD_ID,
    title: info?.title ?? "Mood board",
    caption: info?.caption ?? "Mood board world · prompt structure",
    description:
      info?.description ??
      "Each image gets a new scene from the mood board, written in the creative-direction prompt structure. Add notes below only when a batch needs something specific (a city, a colour story, a pose).",
    goal: direction,
    library: "",
    favourite: !!info?.favourite,
    builtIn: true,
    edited: false,
    auto: false,
    thumb,
  };
}

/** It sits first, unless other looks are starred and it is not; hidden, it is left out. */
export function withMoodBoard(looks: SkillInfo[], entry: SkillInfo, hidden: boolean): SkillInfo[] {
  if (hidden) return looks;
  if (entry.favourite) return [entry, ...looks];
  return [...looks.filter((x) => x.favourite), entry, ...looks.filter((x) => !x.favourite)];
}
