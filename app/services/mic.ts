export const MIC_FAILURE_EVENT = 'yue:mic-failure';

export type MicProblem = { code: string; detail?: string };
export type MicFailureDetail = { takeId: symbol | null; problem: MicProblem };
