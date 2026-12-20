// Both readers search the same revision of user and assistant text. Metadata
// remains searchable before a transcript has ever been opened.
export function messageSearch(query: string) {
  const fts = Array.from(query).length >= 3
  if (!query) return { cte: "", join: "", hit: "NULL", params: [] }
  if (fts)
    return {
      cte: "WITH matches AS MATERIALIZED (SELECT session_id,min(ordinal) AS ordinal FROM messages_fts WHERE messages_fts MATCH ? GROUP BY session_id) ",
      join: "LEFT JOIN matches f ON f.session_id=s.id",
      hit: "CASE WHEN s.synced_level>=1 THEN f.ordinal END",
      params: ['content : "' + query.replaceAll('"', '""') + '"'],
    }
  return {
    cte: "",
    join: "",
    hit: "CASE WHEN s.synced_level>=1 THEN (SELECT m.ordinal FROM messages m WHERE m.session_id=s.id AND m.role IN ('user','assistant') AND instr(lower(m.text),lower(?)) ORDER BY m.ordinal LIMIT 1) END",
    params: [query],
  }
}
export const metadataMatch =
  "instr(lower(CASE WHEN s.title_safe THEN s.title ELSE '' END),lower(?)) OR instr(lower(s.recent_preview),lower(?)) OR instr(lower(s.project_name),lower(?))"
