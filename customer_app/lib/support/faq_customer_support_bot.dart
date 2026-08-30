import '../data/faq_data.dart';
import 'customer_support_bot.dart';

/// Result of matching a user question against the FAQ.
///
/// Returned by [FaqCustomerSupportBot.findBestMatch] for testability.
class FaqMatch {
  /// The FAQ entry that best matched the user's question.
  final FaqItem item;

  /// A score in the range [0.0, 1.0]. Higher means a stronger match.
  final double score;

  const FaqMatch({required this.item, required this.score});
}

/// Local FAQ-based customer support bot.
///
/// Matches user questions against the keyword list in [FaqItem.keywords]
/// plus the FAQ question itself. No network calls are made and no
/// secrets are required.
///
/// The matching algorithm:
///
/// 1. Normalize input — lowercase, strip Swedish-friendly punctuation,
///    collapse whitespace.
/// 2. Tokenize using a regex that treats Swedish letters (a–ö) as
///    word characters.
/// 3. For each [FaqItem], build a haystack from its question text plus
///    its keyword list.
/// 4. Compute overlap between the user tokens and the haystack tokens.
/// 5. Add a small bonus for full-phrase hits (the user's question text
///    appears verbatim inside an FAQ entry's haystack).
/// 6. Normalize the raw score by the smaller of the two token sets so a
///    short question is not unfairly outscored by a long FAQ entry.
class FaqCustomerSupportBot implements CustomerSupportBot {
  /// All FAQs available to this bot.
  final List<FaqItem> faqItems;

  /// Minimum score required to accept a match.
  ///
  /// Below this threshold the bot returns the fallback answer instead of
  /// guessing.
  final double matchThreshold;

  /// Build a bot over a specific FAQ list.
  const FaqCustomerSupportBot({
    required this.faqItems,
    this.matchThreshold = 0.3,
  });

  /// Convenience constructor using the project-wide FAQ list.
  factory FaqCustomerSupportBot.defaultBot() {
    return FaqCustomerSupportBot(faqItems: defaultFaqItems);
  }

  /// Standard reply when no FAQ matches with sufficient confidence.
  static const String fallbackAnswer =
      'Jag hittar tyvarr inget bra svar pa den fragan annu.\n\n'
      'Prova garna nagon av vara vanliga fragor ovan.';

  @override
  Future<String> answer(String question) async {
    final match = findBestMatch(question);
    if (match == null) {
      return fallbackAnswer;
    }
    return match.item.answer;
  }

  /// Inspect the bot's best match for a question.
  ///
  /// Returns `null` when nothing clears [matchThreshold].
  FaqMatch? findBestMatch(String question) {
    final queryTokens = _tokenize(question);
    if (queryTokens.isEmpty) {
      return null;
    }

    FaqMatch? best;
    for (final faq in faqItems) {
      final score = _score(queryTokens, faq);
      if (best == null || score > best.score) {
        best = FaqMatch(item: faq, score: score);
      }
    }

    if (best == null || best.score < matchThreshold) {
      return null;
    }
    return best;
  }

  /// Lowercase, strip punctuation and split into tokens.
  ///
  /// Public for testing — prefer [answer] for runtime use.
  static List<String> tokenize(String input) => _tokenize(input);

  static List<String> _tokenize(String input) {
    final normalized = _normalize(input);
    if (normalized.isEmpty) return const <String>[];

    // Match runs of Swedish letters/digits as tokens. Swedish letters
    // (å, ä, ö, and their upper-case counterparts) are first-class
    // Unicode characters so they are matched by `\p{L}` in Dart regex.
    final matches = RegExp(r'[\p{L}\p{N}]+', unicode: true).allMatches(normalized);
    return matches.map((m) => m.group(0)!).toList(growable: false);
  }

  static String _normalize(String input) {
    var s = input.toLowerCase();
    // Replace common Swedish punctuation/whitespace with a single space.
    s = s.replaceAll(RegExp(r'[^\p{L}\p{N}\s]+', unicode: true), ' ');
    s = s.replaceAll(RegExp(r'\s+'), ' ').trim();
    return s;
  }

  double _score(List<String> queryTokens, FaqItem faq) {
    // Haystack = tokens from question + the curated keyword list.
    final questionTokens = _tokenize(faq.question);
    final haystackTokens = <String>[
      ...questionTokens,
      ...faq.keywords.map(_normalize).map(_tokenize).expand((e) => e),
    ];

    final haystackSet = haystackTokens.toSet();
    final querySet = queryTokens.toSet();

    if (haystackSet.isEmpty || querySet.isEmpty) return 0.0;

    final intersection = querySet.intersection(haystackSet).length;

    // Phrase bonus: if the user's full normalized text appears inside
    // any haystack phrase (question or a multi-word keyword), boost
    // the score significantly. Phrase matches are a much stronger
    // signal than a single overlapping token.
    final phraseHit = _hasPhraseHit(queryTokens, haystackTokens) ||
        _hasMultiWordKeywordHit(queryTokens, faq.keywords);

    // If there is no phrase hit we need at least two overlapping
    // tokens before we trust the result. A single matching word such
    // as "swish" alone is too ambiguous to commit to.
    if (!phraseHit && intersection < 2) return 0.0;

    // Jaccard-style overlap, normalized by the smaller of the two
    // sets so a 3-word question against a 10-word FAQ isn't doomed.
    final denominator = querySet.length < haystackSet.length
        ? querySet.length
        : haystackSet.length;

    var score = intersection / denominator;

    // Question-text bonus: how many of the user's tokens actually
    // overlap with the FAQ's *question text* (not just keywords).
    // This breaks ties between FAQs that share common keywords but
    // differ in their actual question wording. We add a bonus
    // proportional to how much of the question is matched, so an
    // FAQ whose full question is mirrored in the user's input ranks
    // higher than one whose question only shares stopwords.
    final questionSet = questionTokens.toSet();
    final questionOverlap = querySet.intersection(questionSet).length;
    if (questionOverlap >= 2 && questionSet.isNotEmpty) {
      final questionRatio = questionOverlap / questionSet.length;
      score = (score + 0.25 + 0.25 * questionRatio).clamp(0.0, 1.0);
    }

    if (phraseHit) {
      score = (score + 0.45).clamp(0.0, 1.0);
    }

    return score;
  }

  bool _hasPhraseHit(List<String> queryTokens, List<String> haystackTokens) {
    if (queryTokens.length < 2) return false;
    final queryPhrase = queryTokens.join(' ');

    for (var i = 0; i <= haystackTokens.length - queryTokens.length; i++) {
      final slice = haystackTokens.sublist(i, i + queryTokens.length);
      if (slice.join(' ') == queryPhrase) return true;
    }
    return false;
  }

  bool _hasMultiWordKeywordHit(
    List<String> queryTokens,
    List<String> keywords,
  ) {
    // A multi-word keyword (e.g. "boka av") that appears as a contiguous
    // run inside the user's tokens should also count as a strong signal.
    final queryPhrase = queryTokens.join(' ');
    for (final kw in keywords) {
      final k = kw.trim();
      if (!k.contains(' ') || k.length < 3) continue;
      if (queryPhrase.contains(k)) return true;
    }
    return false;
  }
}