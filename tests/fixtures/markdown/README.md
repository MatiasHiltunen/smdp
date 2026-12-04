# Upstream fixture attribution

| Fixture | Source | Numbered examples |
| --- | --- | ---: |
| `commonmark.json` | [CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/) by John MacFarlane, [machine-readable examples](https://spec.commonmark.org/0.31.2/spec.json) | 652 |
| `gfm.json` | [GitHub Flavored Markdown 0.29-gfm](https://github.github.com/gfm/) by GitHub, based on John MacFarlane's CommonMark specification | 677 |

These two fixture files, including their repackaging here, are licensed under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), not the
library's MIT license. The upstream Markdown and expected HTML are retained.
We keep the example ID and section, omit page/line metadata, and convert the
published GFM page's presentation markup and visible tabs back to test data.
The suites overlap; 1,329 is a count of spec examples, not of unique documents.

Tests read the checked-in copies. To reproduce them, download the **two input
files** linked above (`spec.json` and the GFM **HTML page**) and run:

```sh
node scripts/import-markdown-examples.mjs /path/to/spec.json /path/to/gfm.html
```

The importer verifies both upstream SHA-256 digests and contiguous example
numbers. The conformance tests also pin the digests of the converted copies.
A future spec upgrade requires a deliberate review of both data and baselines.
The three `*-failures.json` files are SMDP review data, not upstream expected
output. All of these files are test-only and outside the npm package allowlist.
