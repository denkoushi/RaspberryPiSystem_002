export const palletTrackingQueryKeys = {
  timeline: (from: string, to: string) => ['pallet-tracking', 'timeline', from, to] as const
};
