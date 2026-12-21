# Packet scoring

The packet score is a **soft penalty**: lower values are preferred, but the
score does not determine whether a packet satisfies its hard template rules.
Those rules are validated separately.

## Total score

For all packets in a layout, the default total is:

$$
\mathrm{Score}
= 1 \cdot \frac{A}{\mu_A}
+ 1 \cdot \frac{P}{\mu_P}
+ 3 \cdot \frac{N}{\mu_N}
$$

where:

- \(A\) is the number of adjacent pairs in the same broad category, counted within each
  packet's tossup sequence and its bonus sequence.
- \(P\) is the sum of pairwise similarity scores for every pair of questions
  within each packet, across both tossups and bonuses. Order does not matter
  for this term.
- \(N\) is the nearby-order penalty. Within each packet's tossup sequence and
  bonus sequence, it sums pair similarity divided by the pair's distance for
  pairs up to three positions apart.
- \(\mu_A\), \(\mu_P\), and \(\mu_N\) are the respective term means over the
  sampled random layouts that satisfy the same hard rules. Each term is divided
  by its own mean before its weight is applied. If a term's sampled mean is
  zero, its divisor is 1, avoiding division by zero.

For example, if a pair has similarity \(0.6\) and the questions are two
positions apart in the same tossup or bonus sequence, this pair contributes
\(0.6\) to the raw \(P\) term and \(0.3\) to raw \(N\). Its normalized
contribution is \(0.6/\mu_P + 3(0.3/\mu_N)\), not counting any other pairs or
adjacency penalties. The same-packet term includes tossup-bonus pairs; the
nearby term only compares questions within the same type's ordered sequence.

The weights and nearby window can be changed. Since each raw term is divided
by its random-layout mean, a weight expresses that term's relative importance
instead of mixing counts and similarity sums with different scales. A zero
weight disables its term. The defaults are defined by
[`SoftWeights`](../qtpp/scoring.py), and the score is calculated by
[`score_packet`](../qtpp/scoring.py).

On the Compare page, the **Adjacent category** weight multiplies the count of
adjacent same-category pairs after normalization, **Same-packet similarity**
multiplies the normalized pairwise-similarity sum across all questions in a
packet, and **Nearby similarity** multiplies the normalized distance-adjusted
pair similarity within each ordered tossup or bonus sequence. **Nearby window**
sets the maximum distance used for that last term. These preferences do not
change hard-rule validation.

### Browser penalty index

The browser displays the weighted score on an index where the sampled random
mean for that scorer is 100: `index = 100 * score / random mean`. For example,
an index of 30 is a 70% lower penalty than random; an index of 120 is 20%
higher. The percentage comparison remains visible. Index component values add
up to the total index, and swap changes are expressed in index points. The
index and percentage are unavailable when the random mean is zero or missing.

The index is a comparison of model penalties, not a grade or count of editorial
problems. Baselines depend on the pool, hard rules, scorer, weights, seed and
random samples. The browser's index changes presentation, not solver behavior
or the scores returned by the Python and HTTP APIs. Swap previews may also
include current soft pair preferences, so their estimated index changes can
differ from the recalculated index after applying a swap.

## Pairwise similarity

The default pair score is a weighted blend:

$$
\mathrm{sim}(q_i,q_j)
= 0.90 \cdot T(q_i,q_j)
+ 0.07 \cdot U(q_i,q_j)
+ 0.03 \cdot C(q_i,q_j)
$$

where:

- \(T\) is TF-IDF cosine similarity of the questions' searchable text.
- \(U\) is 1 when the question topics agree at the subcategory level, and 0
  otherwise. Subcategory agreement requires the same broad category and
  accounts for alternate subcategory labels.
- \(C\) is 1 when the broad categories match, and 0 otherwise.

Topic penalties from `alternate_subcategory` are added on top of this blend
(each pair score is capped at 1): +0.5 when two questions share an alternate
subcategory (a "family"; catch-alls such as Misc Literature are ignored), half
that when the shared family is only a classifier guess for a question with a
blank alternate subcategory, and a configured theme penalty when questions in
different categories share a theme. The browser workspace exposes these under
the soft scoring weights. Its theme penalty is set to +0.25 by default, but
the shipped taxonomy contains no themes, so it currently adds nothing.

The **Shared alternate subcategory penalty** and **Cross-category theme
penalty** fields set the amounts added for those pair matches. **Guess missing
alternate subcategories** enables curated family guesses for questions with a
blank tag; a guessed match counts at half the family penalty. The text-only
and topic-only scorers change the base similarity calculation, but configured
family and theme penalties are still applied when their respective matches
exist.

The default searchable text uses sanitized question wording when available
(otherwise the original wording) and primary answers. For bonuses it includes
the lead-in and the wording and primary answer for each part. Tokenization
lowercases text and removes stopwords; it does not stem or lemmatize tokens.

The weights are defaults selected based on reviewed similarity-pair
calibration, not learned automatically. A scorer may be replaced or augmented
with reviewed human judgments, so the pair formula can differ for a given
build. See [`similarity.py`](../qtpp/similarity.py) and the
[calibration and benchmark notes](../STEP-2-BENCHMARK.md).

## Reading comparisons

An editor may choose Soft conflict or Hard conflict for a pair. Soft conflicts
add a separate cost of 1 for each pair that remains together, including
tossup–bonus pairs; they allow the pair to share a packet and do not change
hard-rule validation. Hard conflicts are passed to the solver as separation
constraints and prevent the pair from sharing a packet in future drafts. If
the remaining constraints make a hard pair infeasible, the solver reports the
infeasibility rather than silently ignoring it.

The per-term normalization makes each scorer's random-layout mean approximately
one unit per active term at weight 1. The workspace also reports improvement
over random layouts that obey the same hard rules, scored with the same scorer.
With multiple scorers selected, its “referee” value is the average improvement
over those random baselines; solvers do not directly optimize that average.

Similarity is a ranking signal, not a judgment that questions are duplicates
or that players will necessarily find them confusing. Review the generated
packets as well as their scores.

The Compare page includes keyboard-focusable and hoverable info icons beside
scoring controls and result measures for brief definitions of their inputs and
interpretation.
