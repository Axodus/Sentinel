// Narrow live-publication compatibility for inconclusive R1M3 receipts.
const CANDIDATE_SYMBOL = /^[A-Z0-9]{1,20}USDT$/;
export function projectReceiptForLivePublication(receipt, project) {
  if (typeof project !== 'function') throw new Error('UI_PUBLICATION_PROJECTOR_UNAVAILABLE');
  if (receipt?.terminalState !== 'INCONCLUSIVE') return project(receipt);
  const candidates = receipt.newCandidates === undefined ? [] : receipt.newCandidates;
  if (!Array.isArray(candidates) || candidates.length > 1000
    || new Set(candidates).size !== candidates.length
    || candidates.some((symbol) => typeof symbol !== 'string' || !CANDIDATE_SYMBOL.test(symbol)
      || !Array.isArray(receipt.profileState)
      || !receipt.profileState.some((row) => row?.symbol === symbol && row.state === 'WATCH'))) {
    throw new Error('R1M3_NEW_CANDIDATES_INVALID');
  }
  return project({ ...receipt, newCandidates: [] });
}
