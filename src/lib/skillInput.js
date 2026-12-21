// Turns what someone typed into the skills box into separate skills. People
// sometimes type "POWER BI, EXCEL, PYTHON" and press Enter, which used to be
// saved as one long skill that can't be filtered or matched to a role's
// required skills.
//
// The text is split on commas, each piece is trimmed, empty pieces are dropped
// and repeats are removed ignoring case. Pieces already in `existing` (ignoring
// case) are skipped. At most `max` skills are kept in total: any that don't fit
// are returned as `leftover` (comma-joined) so the caller can leave them in the
// input rather than silently lose them.
export function addSkillsFromText(existing, text, max) {
  const have = new Set(existing.map((s) => s.toLowerCase()))
  const fresh = []
  for (const piece of String(text).split(',')) {
    const skill = piece.trim()
    const key = skill.toLowerCase()
    if (!skill || have.has(key)) continue
    have.add(key)
    fresh.push(skill)
  }
  const room = Math.max(0, max - existing.length)
  return {
    skills: [...existing, ...fresh.slice(0, room)],
    leftover: fresh.slice(room).join(', '),
  }
}
