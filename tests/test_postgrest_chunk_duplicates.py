"""A duplicate id must not change what a chunked in() read answers.

What would break: one unchunked ``in.(a,...,a)`` returns a's rows once, but split so that a lands in two chunks, both
chunks return them and the merged section counts them twice: a count or a sum over it is inflated (CLAUDE.md #5).
"""

import unittest

from modules import postgrest_chunks as pc
from tests import test_media_store_failure_matrix as matrix


class DuplicateAcrossChunks(unittest.TestCase):
    read = matrix.ChunkedReads.read
    rows_for = matrix.ChunkedReads.rows_for

    def test_a_duplicate_id_across_a_chunk_boundary_does_not_double_its_rows(self):
        uniq = matrix._ids(pc.CHUNK_SIZE)
        sec, sent = self.read(uniq + [uniq[0]], self.rows_for(uniq))
        self.assertTrue(sec.ok)
        self.assertEqual(len(sec.data), len(uniq), "a duplicate id doubled its rows across chunks")
        self.assertEqual(len(sent), 1, "a duplicate cost an extra request")


if __name__ == "__main__":
    unittest.main()
