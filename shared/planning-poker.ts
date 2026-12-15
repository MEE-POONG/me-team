export const storyPointValues = [0, 1, 2, 3, 5, 8, 13, 21, 34] as const;
export const pokerDeck = [...storyPointValues, '?'] as const;

export type StoryPoints = typeof storyPointValues[number];
export type PokerVote = typeof pokerDeck[number];

export type PokerAction = { roundId: string | null } & (
  { action: 'start' | 'reveal' }
  | { action: 'vote'; value: PokerVote }
  | { action: 'finalize'; value: StoryPoints }
);

export interface PlanningPoker {
  canManage: boolean;
  canVote: boolean;
  storyPoints: StoryPoints | null;
  round: {
    id: string;
    status: 'voting' | 'revealed' | 'finalized';
    voteCount: number;
    myVote: PokerVote | null;
    results?: { value: PokerVote; count: number }[];
  } | null;
}

export function isStoryPoints(value: unknown): value is StoryPoints {
  return typeof value === 'number' && storyPointValues.some(points => points === value);
}

export function isPokerVote(value: unknown): value is PokerVote {
  return value === '?' || isStoryPoints(value);
}
