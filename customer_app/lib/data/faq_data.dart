/// Frequently asked questions used by the local FAQ bot.
///
/// To add or edit a question, simply append a new [FaqItem] to the list
/// below — no other code changes are needed. Each entry has three parts:
///
/// * [FaqItem.question] — the question shown to the customer and matched
///   against the user's input.
/// * [FaqItem.answer] — the answer shown when this FAQ matches.
/// * [FaqItem.keywords] — extra Swedish words (lowercase, no punctuation)
///   that should also trigger this answer. Useful for catching word forms
///   like "boka", "bokar", "bokning" without relying on stemming.
///
/// The list is the single source of truth for the Kundtjanst support bot.
library;

class FaqItem {
  /// The question shown in the FAQ list and matched against user input.
  final String question;

  /// The answer returned when this FAQ matches the user's question.
  final String answer;

  /// Extra Swedish words that should boost the score for this FAQ.
  ///
  /// Use lowercase, no punctuation. Include common word forms such as
  /// "boka", "bokar", "bokning" so all variants match.
  final List<String> keywords;

  const FaqItem({
    required this.question,
    required this.answer,
    required this.keywords,
  });
}

/// All FAQ entries available to the local support bot.
///
/// Edit this list freely — adding or removing entries does not require
/// any other code changes.
const List<FaqItem> faqItems = [
  FaqItem(
    question: 'Hur bokar jag ett solarium?',
    answer:
        'Oppna fliken "Platser" i appen, valj den plats du vill besoka, '
        'valj en ledig solariesang och tryck pa "Boka solarium". Du far '
        'sedan valja tid och genomfora betalningen direkt i appen.',
    keywords: [
      'boka',
      'bokar',
      'bokning',
      'boka solarium',
      'bokar solarium',
      'solariesang',
      'tid',
      'plats',
    ],
  ),
  FaqItem(
    question: 'Hur fungerar betalningen?',
    answer:
        'Betalningen sker direkt i appen via kort eller Swish nar du '
        'genomfor din bokning. Priset raknas per minut och visas tydligt '
        'innan du bekrastar bokningen.',
    keywords: [
      'betalning',
      'betala',
      'betalar',
      'kort',
      'swish',
      'pris',
      'kostar',
      'kosta',
      'kr',
      'peng',
    ],
  ),
  FaqItem(
    question: 'Hur lange kan jag sola?',
    answer:
        'Du valjer själv hur många minuter du vill boka, fran 1 minut upp '
        'till 60 minuter. Rekommendationen ar att inte sola langre an '
        'kroppen och huden behover. Priset ar detsamma oavsett tid.',
    keywords: [
      'lange',
      'tid',
      'minuter',
      'minut',
      'max',
      'mest',
      'hur manga',
      'lang',
      'kort',
    ],
  ),
  FaqItem(
    question: 'Hur avbokar jag?',
    answer:
        'Du kan avboka din tid via fliken "Mina besok" i appen. Oppna '
        'det aktuella besoket och tryck pa "Avboka". Observera att '
        'avbokning kan vara tidsbegransad och inte alltid mojlig.',
    keywords: [
      'avboka',
      'avbokar',
      'avbokning',
      'boka av',
      'makulera',
      'stanga av',
      'ta bort',
    ],
  ),
  FaqItem(
    question: 'Nar oppnar och stanger ni?',
    answer:
        'Vara solarier ar oppet dygnet runt, alla dagar i veckan. Nar du '
        'har en aktiv bokning kan du ga in i solariet under hela den '
        'bokade tiden.',
    keywords: [
      'oppna',
      'oppet',
      'stanger',
      'stangd',
      'tider',
      'oppettider',
      'nar',
      'idag',
      'ikvall',
      'imorgon',
      'helg',
      'veckodag',
    ],
  ),
  FaqItem(
    question: 'Vad gor jag om dorren inte oppnas?',
    answer:
        'Om dorren till solariet inte oppnas nar du har en aktiv bokning: '
        'kontrollera att din bokning ar aktiv under "Mina besok". Om allt '
        'ser ratt ut, prova att stanga och oppna dorren igen efter ett par '
        'sekunder. Om problemet kvarstar, kontakta oss sa hjalper vi dig.',
    keywords: [
      'dorr',
      'dorren',
      'oppnas',
      'oppna',
      'las',
      'lasen',
      'fastnat',
      'fast',
      'inlas',
    ],
  ),
  FaqItem(
    question: 'Vad gor jag om solariet inte startar?',
    answer:
        'Om solariet inte startar nar du har gatt in: stang dorren ordentligt '
        'och vanta nagra sekunder — sessionen startar normalt automatiskt. '
        'Om lampan fortfarande inte tands, oppna "Mina besok" och kontrollera '
        'att din bokning ar aktiv och att tiden inte har gatt ut.',
    keywords: [
      'solarium',
      'solariet',
      'startar',
      'start',
      'tands',
      'lampa',
      'lampan',
      'fungerar',
      'fungerar inte',
      'trasig',
    ],
  ),
];

/// Same list as [faqItems], but exposed under a different name so bot
/// constructors can reference it without shadowing their own instance
/// field. Prefer editing [faqItems] above.
const List<FaqItem> defaultFaqItems = faqItems;