#!/usr/bin/env python3
"""Offline unit tests for Bi-Temporal Memory, PPR Multi-Hop Recall,
Procedural Boosting, Obsidian Vault Sync, and Sleep-Time Consolidation."""

from __future__ import annotations

import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from pathlib import Path

OPENCODE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for _p in (os.path.join(OPENCODE_DIR, "lib"), os.path.join(OPENCODE_DIR, "scripts")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

os.environ["OLLAMA_HOST"] = "127.0.0.1:9"  # deterministic offline mode (no Ollama required)

import agy_memory_engine as eng_mod
import agy_recall as recall_mod
import zenith_dream as dream_mod


class BiTemporalMigrationAndSupersedingTest(unittest.TestCase):
    def test_idempotent_migration_on_legacy_db_and_non_destructive_superseding(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = os.path.join(tmp, "l2_memory.db")
            # Simulate a legacy DB without bi-temporal columns or memory_edges
            con = sqlite3.connect(db_path)
            con.executescript("""
                CREATE TABLE facts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    domain TEXT NOT NULL,
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    content_hash TEXT,
                    origin TEXT NOT NULL,
                    verified INTEGER NOT NULL DEFAULT 0,
                    superseded_by INTEGER DEFAULT NULL,
                    deleted INTEGER NOT NULL DEFAULT 0,
                    access_count INTEGER NOT NULL DEFAULT 0,
                    last_accessed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO facts(domain, title, content, origin, verified)
                VALUES ('coding', 'Default browser', 'Uses Firefox as default browser', 'user-statement', 1);
            """)
            con.commit()
            con.close()

            # Initialize engine twice -> idempotent migration
            eng = eng_mod.AGYMemoryEngine(tmp)
            eng2 = eng_mod.AGYMemoryEngine(tmp)
            self.assertEqual(eng.db_path, eng2.db_path)

            with closing(sqlite3.connect(db_path)) as con:
                cols = {r[1] for r in con.execute("PRAGMA table_info(facts)").fetchall()}
                for expected in ("valid_from", "valid_until", "ingested_at", "superseded_by", "memory_kind"):
                    self.assertIn(expected, cols)
                has_edges = con.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_edges'"
                ).fetchone()
                self.assertIsNotNone(has_edges)

            # Non-destructive contradiction superseding via add_fact(auto_supersede=True)
            new_id = eng.add_fact(
                "coding",
                "Default browser",
                "Switched to Brave browser for daily development",
                origin="user-statement",
                verified=1,
                memory_kind="semantic",
                auto_supersede=True,
            )

            with closing(sqlite3.connect(db_path)) as con:
                con.row_factory = sqlite3.Row
                old_row = con.execute("SELECT * FROM facts WHERE id = 1").fetchone()
                self.assertIsNotNone(old_row)
                self.assertEqual(old_row["deleted"], 0)
                self.assertIsNotNone(old_row["valid_until"])
                self.assertEqual(int(old_row["superseded_by"]), new_id)

                # Active-only recall excludes invalidated fact 1
                active_hits = recall_mod.hybrid_facts(con, "default browser", include_historical=False)
                active_ids = [r["id"] for r in active_hits]
                self.assertIn(new_id, active_ids)
                self.assertNotIn(1, active_ids)

                # Historical recall includes both active and superseded facts
                hist_hits = recall_mod.hybrid_facts(con, "default browser", include_historical=True)
                hist_ids = [r["id"] for r in hist_hits]
                self.assertIn(new_id, hist_ids)
                self.assertIn(1, hist_ids)

            # Direct invalidate_memory without replacement
            fid3 = eng.add_fact("general", "Temp preference", "Prefers dark theme at night", origin="user-statement")
            self.assertTrue(eng.invalidate_memory(fid3, reason="no-longer-true"))
            self.assertFalse(eng.invalidate_memory(fid3, reason="already-invalidated"))

    def test_include_historical_without_ppr_when_qvec_present(self):
        with tempfile.TemporaryDirectory() as tmp:
            eng = eng_mod.AGYMemoryEngine(tmp)
            old_id = eng.add_fact(
                "coding",
                "Gateway port",
                "Omniroute gateway listens on port 8080",
                origin="user-statement",
                verified=1,
                memory_kind="semantic",
            )
            new_id = eng.add_fact(
                "coding",
                "Gateway port",
                "Omniroute gateway listens on port 20128",
                origin="user-statement",
                verified=1,
                memory_kind="semantic",
                auto_supersede=True,
            )

            with closing(sqlite3.connect(eng.db_path)) as con:
                recall_mod.ensure_schema(con)
                # Embed ONLY the active fact (fact_vectors excludes superseded/historical facts)
                active_vec = [1.0, 0.0, 0.0, 0.0]
                con.execute(
                    "INSERT INTO fact_vectors(fact_id, model, hash, vec) VALUES (?,?,?,?)",
                    (new_id, recall_mod.EMBED_MODEL, "h_new", recall_mod.pack(active_vec)),
                )
                con.commit()

                # With qvec present and use_ppr=False, include_historical=True must still return old_id
                hist_hits = recall_mod.hybrid_facts(
                    con,
                    "omniroute gateway port",
                    qvec=active_vec,
                    include_historical=True,
                    use_ppr=False,
                    limit=5,
                )
                hist_ids = [r["id"] for r in hist_hits]
                self.assertIn(new_id, hist_ids)
                self.assertIn(old_id, hist_ids)

                # With include_historical=False, old_id remains excluded
                active_hits = recall_mod.hybrid_facts(
                    con,
                    "omniroute gateway port",
                    qvec=active_vec,
                    include_historical=False,
                    use_ppr=False,
                    limit=5,
                )
                active_ids = [r["id"] for r in active_hits]
                self.assertIn(new_id, active_ids)
                self.assertNotIn(old_id, active_ids)


class PPRMultiHopAndProceduralBoostTest(unittest.TestCase):
    def test_ppr_multi_hop_a_to_b_to_c(self):
        with tempfile.TemporaryDirectory() as tmp:
            eng = eng_mod.AGYMemoryEngine(tmp)
            id_a = eng.add_fact(
                "coding",
                "Zephyr telemetry daemon",
                "Zephyr daemon streams hardware sensor packets over unix socket",
                origin="verified-fact",
                verified=1,
                memory_kind="semantic",
            )
            id_b = eng.add_fact(
                "coding",
                "Ringbuffer serializer",
                "Binary frame serializer compacts telemetry buffers into fixed pages",
                origin="verified-fact",
                verified=1,
                memory_kind="semantic",
            )
            id_c = eng.add_fact(
                "coding",
                "NVMe flush cadence",
                "Storage controller flushes writeback pages every thirty seconds",
                origin="verified-fact",
                verified=1,
                memory_kind="semantic",
            )
            eng.add_edge(id_a, id_b, rel_type="feeds_into", weight=1.0)
            eng.add_edge(id_b, id_c, rel_type="persists_to", weight=1.0)

            with closing(sqlite3.connect(eng.db_path)) as con:
                # Query mentions only node A's vocabulary; PPR should pull in B and C via A -> B -> C
                results = recall_mod.hybrid_facts(con, "zephyr telemetry daemon", limit=5, use_ppr=True)
                ids = [r["id"] for r in results]
                self.assertEqual(ids[0], id_a)
                self.assertIn(id_b, ids)
                self.assertIn(id_c, ids)

                # Without PPR, node C is not recalled by node A's query
                no_ppr = recall_mod.hybrid_facts(con, "zephyr telemetry daemon", limit=5, use_ppr=False)
                self.assertNotIn(id_c, [r["id"] for r in no_ppr])

    def test_procedural_memory_boosted_on_debug_queries(self):
        with tempfile.TemporaryDirectory() as tmp:
            eng = eng_mod.AGYMemoryEngine(tmp)
            ep_id = eng.add_fact(
                "coding",
                "Waybar audio module error",
                "Waybar audio module error happened after pulseaudio update",
                origin="user-statement",
                verified=1,
                memory_kind="episodic",
            )
            proc_id = eng.add_fact(
                "coding",
                "Waybar audio module error",
                "Fix waybar audio module error by restarting wireplumber service",
                origin="verified-fact",
                verified=1,
                memory_kind="procedural",
            )
            with closing(sqlite3.connect(eng.db_path)) as con:
                res = recall_mod.hybrid_facts(con, "waybar audio module error", limit=5)
                self.assertTrue(len(res) >= 2)
                self.assertEqual(res[0]["id"], proc_id)
                self.assertTrue(res[0].get("procedural_boost"))
                self.assertIn(ep_id, [r["id"] for r in res])


class ObsidianVaultRoundtripAndConsolidateTest(unittest.TestCase):
    def test_export_manual_edit_wikilink_import_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            eng = eng_mod.AGYMemoryEngine(tmp)
            vault_dir = os.path.join(tmp, "memory-vault")
            id1 = eng.add_fact(
                "coding",
                "Omniroute gateway",
                "Omniroute runs locally on port 20128",
                origin="verified-fact",
                verified=1,
                memory_kind="semantic",
            )
            id2 = eng.add_fact(
                "coding",
                "Ollama embeddings",
                "Local Ollama serves embeddinggemma on port 11434",
                origin="verified-fact",
                verified=1,
                memory_kind="procedural",
            )

            # 1. Export to Obsidian vault
            exp = dream_mod.export_vault(eng.db_path, vault_dir)
            self.assertEqual(exp["exported"], 2)
            self.assertTrue(os.path.exists(os.path.join(vault_dir, "00-index.md")))
            for folder in dream_mod.VAULT_FOLDERS:
                self.assertTrue(os.path.isdir(os.path.join(vault_dir, folder)))

            # Locate exported file for id1 and simulate manual user edit + typed [[wikilink]]
            f1_matches = list(Path(vault_dir).rglob(f"fact-{id1}-*.md"))
            f2_matches = list(Path(vault_dir).rglob(f"fact-{id2}-*.md"))
            self.assertEqual(len(f1_matches), 1)
            self.assertEqual(len(f2_matches), 1)
            f1_path, f2_path = f1_matches[0], f2_matches[0]

            edited_text = f1_path.read_text(encoding="utf-8") + f"\nUpdated note manually.\n- depends_on:: [[{f2_path.stem}]]\n"
            f1_path.write_text(edited_text, encoding="utf-8")

            # Re-running export BEFORE import must preserve the manual edit!
            exp2 = dream_mod.export_vault(eng.db_path, vault_dir)
            self.assertEqual(exp2["preserved_user_edits"], 1)
            self.assertIn("Updated note manually.", f1_path.read_text(encoding="utf-8"))

            # Also create a brand-new user note in procedural/ with an untyped wikilink
            new_note = Path(vault_dir) / "procedural" / "custom-guardrail.md"
            new_note.write_text(
                "---\nkind: procedural\nscope: coding\ntags: [guardrail]\n---\n\n"
                "# Custom Guardrail\n\nAlways verify [[Omniroute gateway]] before running benchmarks.\n",
                encoding="utf-8",
            )

            # 2. Import edited + new Obsidian notes back into SQLite + memory_edges
            imp = dream_mod.import_vault(eng.db_path, vault_dir)
            self.assertEqual(imp["updated"], 1)
            self.assertEqual(imp["created"], 1)
            self.assertGreaterEqual(imp["edges_upserted"], 2)

            with closing(sqlite3.connect(eng.db_path)) as con:
                con.row_factory = sqlite3.Row
                row1 = con.execute("SELECT content FROM facts WHERE id = ?", (id1,)).fetchone()
                self.assertIn("Updated note manually.", row1["content"])
                edge = con.execute(
                    "SELECT rel_type FROM memory_edges WHERE src_id = ? AND dst_id = ? AND valid_until IS NULL",
                    (str(id1), str(id2)),
                ).fetchone()
                self.assertIsNotNone(edge)
                self.assertEqual(edge["rel_type"], "depends_on")

                created_row = con.execute(
                    "SELECT id, memory_kind FROM facts WHERE title = 'Custom Guardrail'"
                ).fetchone()
                self.assertIsNotNone(created_row)
                self.assertEqual(created_row["memory_kind"], "procedural")

    def test_consolidate_dry_run_and_live(self):
        with tempfile.TemporaryDirectory() as tmp:
            eng = eng_mod.AGYMemoryEngine(tmp)
            vault_dir = os.path.join(tmp, "memory-vault")
            # Near-duplicate pair
            eng.add_fact(
                "coding",
                "Python test runner",
                "Use python3 unittest to execute offline memory tests quickly",
                origin="auto-extracted",
                verified=0,
            )
            eng.add_fact(
                "coding",
                "Python test runner",
                "Use python3 unittest to execute offline memory tests quickly.",
                origin="verified-fact",
                verified=1,
            )
            # Recurring failure facts to distill into procedural guardrail
            eng.add_fact(
                "coding",
                "SQLite WAL lock error",
                "SQLite database failed with lock error during concurrent indexer write",
                origin="verified-fact",
                verified=1,
            )
            eng.add_fact(
                "coding",
                "SQLite WAL timeout fix",
                "SQLite database failed with lock timeout fixed by setting busy timeout",
                origin="verified-fact",
                verified=1,
            )

            # Dry-run CLI with --json must not mutate DB
            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = dream_mod.main(["--db", eng.db_path, "--vault", vault_dir, "--consolidate", "--dry-run", "--json"])
            self.assertEqual(rc, 0)
            dry_report = json.loads(buf.getvalue())
            self.assertTrue(dry_report["dry_run"])
            self.assertGreaterEqual(len(dry_report["deduplicated"]) + len(dry_report["contradictions_superseded"]), 1)
            self.assertGreaterEqual(len(dry_report["procedural_distilled"]), 1)
            self.assertFalse(os.path.exists(os.path.join(vault_dir, "00-index.md")))

            # Live consolidation persists dedup, distilled procedural guardrail, vault export, and PRAGMA optimize
            live_report = dream_mod.consolidate(eng.db_path, vault_dir, dry_run=False)
            self.assertTrue(live_report["optimized"])
            self.assertTrue(os.path.exists(os.path.join(vault_dir, "00-index.md")))
            with closing(sqlite3.connect(eng.db_path)) as con:
                proc_count = con.execute(
                    "SELECT count(*) FROM facts WHERE memory_kind = 'procedural' AND deleted = 0"
                ).fetchone()[0]
                self.assertGreaterEqual(proc_count, 1)

    def test_dot_directory_vault_path_and_manual_prose_below_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            eng = eng_mod.AGYMemoryEngine(tmp)
            # Vault living under a dot directory (like ~/.config/opencode/memory-vault)
            vault_dir = os.path.join(tmp, ".config", "vault")
            id1 = eng.add_fact(
                "coding",
                "SQLite WAL Mode",
                "Enable WAL mode for concurrent reads.",
                origin="verified-fact",
                verified=1,
                memory_kind="semantic",
            )
            id2 = eng.add_fact(
                "coding",
                "Busy Timeout",
                "Set busy_timeout to 15 seconds.",
                origin="verified-fact",
                verified=1,
                memory_kind="procedural",
            )
            eng.add_edge(id1, id2, rel_type="depends_on", weight=1.0)

            exp = dream_mod.export_vault(eng.db_path, vault_dir)
            self.assertEqual(exp["exported"], 2)

            # Hidden folder INSIDE the vault (e.g. .obsidian/) must still be ignored
            obs_dir = Path(vault_dir) / ".obsidian"
            obs_dir.mkdir(parents=True, exist_ok=True)
            (obs_dir / "workspace.md").write_text("# Hidden\n\nShould be ignored\n", encoding="utf-8")

            # Locate exported note with ## Links and append manual prose below ## Links
            f1_matches = list(Path(vault_dir).rglob(f"fact-{id1}-*.md"))
            self.assertEqual(len(f1_matches), 1)
            f1_path = f1_matches[0]
            raw = f1_path.read_text(encoding="utf-8")
            self.assertIn("## Links", raw)

            # Pure generated ## Links must not alter parsed body
            _, parsed_title, parsed_content = dream_mod.parse_markdown_note(raw)
            self.assertEqual(parsed_title, "SQLite WAL Mode")
            self.assertEqual(parsed_content, "Enable WAL mode for concurrent reads.")

            # Appending manual prose below ## Links must be preserved while stripping link bullets
            f1_path.write_text(raw + "\nManual prose appended below links.\n", encoding="utf-8")
            _, _, edited_content = dream_mod.parse_markdown_note(f1_path.read_text(encoding="utf-8"))
            self.assertIn("Enable WAL mode for concurrent reads.", edited_content)
            self.assertIn("Manual prose appended below links.", edited_content)
            self.assertNotIn("depends_on::", edited_content)

            # Re-export must detect manual edit even under .config/vault
            exp2 = dream_mod.export_vault(eng.db_path, vault_dir)
            self.assertEqual(exp2["preserved_user_edits"], 1)

            # Import under .config/vault must scan the 2 vault notes (ignoring .obsidian/) and persist manual prose
            imp = dream_mod.import_vault(eng.db_path, vault_dir)
            self.assertEqual(imp["scanned"], 2)
            self.assertEqual(imp["updated"], 1)
            with closing(sqlite3.connect(eng.db_path)) as con:
                row = con.execute("SELECT content FROM facts WHERE id = ?", (id1,)).fetchone()
                self.assertIn("Manual prose appended below links.", row[0])

    def test_binary_non_utf8_md_file_skipped_on_import_and_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            eng = eng_mod.AGYMemoryEngine(tmp)
            vault_dir = os.path.join(tmp, "memory-vault")
            os.makedirs(os.path.join(vault_dir, "decisions"), exist_ok=True)
            # Corrupt binary .md file
            (Path(vault_dir) / "decisions" / "corrupt-binary.md").write_bytes(b"\xff\xfe\x00\x80")
            # Valid sibling note
            (Path(vault_dir) / "decisions" / "valid-note.md").write_text(
                "---\nkind: semantic\nscope: coding\n---\n\n"
                "# Valid Sibling Note\n\nAlways validate UTF-8 decoding in vault scans.\n",
                encoding="utf-8",
            )

            buf_imp = io.StringIO()
            with redirect_stdout(buf_imp):
                rc_imp = dream_mod.main(["--db", eng.db_path, "--vault", vault_dir, "--import", "--json"])
            self.assertEqual(rc_imp, 0)
            imp_stats = json.loads(buf_imp.getvalue())
            self.assertEqual(imp_stats["created"], 1)
            self.assertGreaterEqual(imp_stats["skipped"], 1)

            buf_exp = io.StringIO()
            with redirect_stdout(buf_exp):
                rc_exp = dream_mod.main(["--db", eng.db_path, "--vault", vault_dir, "--export", "--json"])
            self.assertEqual(rc_exp, 0)

    def test_newly_imported_unembedded_active_note_recallable_when_qvec_present(self):
        with tempfile.TemporaryDirectory() as tmp:
            eng = eng_mod.AGYMemoryEngine(tmp)
            vault_dir = os.path.join(tmp, "memory-vault")
            os.makedirs(os.path.join(vault_dir, "architecture"), exist_ok=True)

            # Seed one embedded fact so scored[] is non-empty when qvec is provided
            existing_id = eng.add_fact(
                "coding",
                "Existing embedded fact",
                "Standard baseline service running on localhost",
                origin="verified-fact",
                verified=1,
                memory_kind="semantic",
            )
            with closing(sqlite3.connect(eng.db_path)) as con:
                recall_mod.ensure_schema(con)
                qvec = [1.0, 0.0, 0.0, 0.0]
                con.execute(
                    "INSERT INTO fact_vectors(fact_id, model, hash, vec) VALUES (?,?,?,?)",
                    (existing_id, recall_mod.EMBED_MODEL, "h_existing", recall_mod.pack(qvec)),
                )
                con.commit()

            # Import a brand-new Obsidian note (no row in fact_vectors yet -> cos is None)
            (Path(vault_dir) / "architecture" / "quantum-cache.md").write_text(
                "---\nkind: semantic\nscope: coding\n---\n\n"
                "# Quantum Cache Protocol\n\nQuantum cache protocol uses deterministic ring hashing.\n",
                encoding="utf-8",
            )
            imp = dream_mod.import_vault(eng.db_path, vault_dir)
            self.assertEqual(imp["created"], 1)

            with closing(sqlite3.connect(eng.db_path)) as con:
                hits = recall_mod.hybrid_facts(
                    con,
                    "quantum cache protocol ring hashing",
                    qvec=qvec,
                    include_historical=False,
                    use_ppr=False,
                    limit=5,
                )
                titles = [r["title"] for r in hits]
                self.assertIn("Quantum Cache Protocol", titles)

    def test_index_md_is_strictly_idempotent_across_exports(self):
        with tempfile.TemporaryDirectory() as tmp:
            eng = eng_mod.AGYMemoryEngine(tmp)
            vault_dir = os.path.join(tmp, "memory-vault")
            eng.add_fact(
                "coding",
                "Idempotent index fact",
                "Exporting twice with no DB changes must not rewrite 00-index.md.",
                origin="verified-fact",
                verified=1,
                memory_kind="semantic",
            )

            dream_mod.export_vault(eng.db_path, vault_dir)
            index_path = Path(vault_dir) / "00-index.md"
            self.assertTrue(index_path.exists())
            first_content = index_path.read_text(encoding="utf-8")
            old_mtime = index_path.stat().st_mtime - 60.0
            os.utime(index_path, (old_mtime, old_mtime))

            # Second export with no changes: 00-index.md must not be rewritten (mtime & updated_at unchanged)
            dream_mod.export_vault(eng.db_path, vault_dir)
            self.assertEqual(index_path.read_text(encoding="utf-8"), first_content)
            self.assertAlmostEqual(index_path.stat().st_mtime, old_mtime, places=2)

            # Adding a new fact must cause 00-index.md to update
            eng.add_fact(
                "coding",
                "Second indexed fact",
                "Now the index content genuinely changed.",
                origin="verified-fact",
                verified=1,
                memory_kind="semantic",
            )
            dream_mod.export_vault(eng.db_path, vault_dir)
            updated_content = index_path.read_text(encoding="utf-8")
            self.assertIn("Second indexed fact", updated_content)
            self.assertGreater(index_path.stat().st_mtime, old_mtime)

    def test_yaml_escaping_wikilink_sanitization_and_repeated_consolidate_idempotency(self):
        with tempfile.TemporaryDirectory() as tmp:
            eng = eng_mod.AGYMemoryEngine(tmp)
            vault_dir = os.path.join(tmp, "memory-vault")

            # Fact with colons, quotes, brackets, pipes, backslashes, and Windows-illegal chars
            id1 = eng.add_fact(
                "coding",
                'Fix C:\\dev\\parser: array[0] | "pipe" <bug>?',
                'Always quote YAML values containing: colons, "quotes", ~, and [[CON|aux*]].',
                origin="verified-fact",
                verified=1,
                memory_kind="semantic",
            )
            # Recurring failure pair to trigger procedural guardrail distillation
            eng.add_fact(
                "coding",
                "Omniroute timeout error on batch requests",
                "Gateway failed with timeout error when batching oversized requests",
                origin="verified-fact",
                verified=1,
            )
            eng.add_fact(
                "coding",
                "Omniroute timeout failure workaround",
                "Gateway failed with timeout failure fixed by chunking batch requests",
                origin="verified-fact",
                verified=1,
            )
            eng.add_edge(id1, 'CON:bad*target|name[1]', rel_type="depends_on", weight=1.0)

            # Run 1 of consolidate
            r1 = dream_mod.consolidate(eng.db_path, vault_dir, dry_run=False)
            self.assertEqual(len(r1["procedural_distilled"]), 1)

            # Verify no exported filename contains Windows-illegal characters and index wikilinks are sanitized
            for md_file in Path(vault_dir).rglob("*.md"):
                for illegal in '<>:"/\\|?*':
                    self.assertNotIn(illegal, md_file.name)
            index_text = (Path(vault_dir) / "00-index.md").read_text(encoding="utf-8")
            # Alias inside [[stem|alias]] must not contain raw '|' or unescaped '[' / ']'
            for link_match in dream_mod._WIKILINK_ANY_RE.finditer(index_text):
                self.assertTrue(bool(link_match.group(1).strip()))

            f1_file = next(Path(vault_dir).rglob(f"fact-{id1}-*.md"))
            meta1, parsed_title1, parsed_content1 = dream_mod.parse_markdown_note(
                f1_file.read_text(encoding="utf-8")
            )
            self.assertEqual(meta1["fact_id"], id1)
            self.assertEqual(parsed_title1, 'Fix C:\\dev\\parser: array[0] | "pipe" <bug>?')
            self.assertIn("Always quote YAML values", parsed_content1)

            # Run 2 & Run 3 of consolidate must be strictly idempotent (0 new guardrails, 0 re-exports)
            r2 = dream_mod.consolidate(eng.db_path, vault_dir, dry_run=False)
            self.assertEqual(len(r2["procedural_distilled"]), 0)
            self.assertEqual(r2["vault_export"]["exported"], 0)
            self.assertGreaterEqual(r2["vault_export"]["unchanged"], 4)

            # Importing unmodified vault back into DB must also produce 0 updates & 0 duplicates
            imp = dream_mod.import_vault(eng.db_path, vault_dir, dry_run=False)
            self.assertEqual(imp["created"], 0)
            self.assertEqual(imp["updated"], 0)


if __name__ == "__main__":
    unittest.main()
