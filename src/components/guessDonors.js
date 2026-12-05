// Sample names often carry the donor ("kang_stim_donor101"). When the same
// donor shows up under more than one condition the design is paired, and the
// comparison is more sensitive if it knows that. Returns datasetId -> donor
// code, or null when the names do not clearly show shared donors.
const DONOR_PATTERN = /(?:^|[\s_.-])(donor|patient|subject|individual|indiv|ind|pt|mouse|animal)[\s_.-]?(\d+[a-z]?)(?=$|[\s_.-])/i;

export function donorFromName(name) {
  const match = DONOR_PATTERN.exec(String(name || ''));
  return match ? `${match[1].toLowerCase()}${match[2].toLowerCase()}` : null;
}

export function guessDonors(rows) {
  if (!Array.isArray(rows) || rows.length < 4) return null;
  if (rows.some(row => String(row.donorCode || '').trim())) return null;
  const donors = new Map();
  const conditionsByDonor = new Map();
  for (const row of rows) {
    const condition = String(row.conditionName || '').trim();
    const donor = donorFromName(row.sampleName) || donorFromName(row.originalFilename);
    if (!condition || !donor) return null;
    donors.set(row.datasetId, donor);
    if (!conditionsByDonor.has(donor)) conditionsByDonor.set(donor, new Set());
    const seen = conditionsByDonor.get(donor);
    if (seen.has(condition)) return null; // two samples of one donor in one condition: not a simple pairing
    seen.add(condition);
  }
  const shared = [...conditionsByDonor.values()].filter(set => set.size > 1).length;
  return shared > 0 ? donors : null;
}
