// What people can answer on site about a station (Docs/arquitetura.md,
// *Perguntas sobre um posto*). The import keeps it in stations.questions; the
// pages of the station and of its location, the API and the trip game's list
// (src/missions.ts) read it from there.

export interface Question {
  // The station it is asked at, when it is about several: the same id on all of
  // them, so it can be told that they carry one question.
  id: string;
  text: string[];                       // as written at its source, in Portuguese; third-party
  hints: { pt: string; en: string }[];  // what to tell whoever answers
  lead?: true;                          // from the community map (LEADS), else from OpenStreetMap
  empty?: true;                         // someone went to see and there was nothing
}

export function questionsOf(raw: string | null | undefined): Question[] {
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list as Question[] : [];
  } catch { return []; }
}

// Still worth asking: nobody is sent where someone already found nothing.
export const isOpen = (q: Question) => !q.empty;
export const openQuestions = (raw: string | null | undefined): Question[] => questionsOf(raw).filter(isOpen);
