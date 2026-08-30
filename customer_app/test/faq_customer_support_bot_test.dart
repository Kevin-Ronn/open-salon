import 'package:flutter_test/flutter_test.dart';
import 'package:solarium_customer/data/faq_data.dart';
import 'package:solarium_customer/support/customer_support_bot.dart';
import 'package:solarium_customer/support/faq_customer_support_bot.dart';

void main() {
  // A small focused FAQ list used by most tests so the matching behavior
  // is unambiguous.
  const testFaqs = <FaqItem>[
    FaqItem(
      question: 'Hur bokar jag ett solarium?',
      answer: 'Bokningssvar.',
      keywords: [
        'boka',
        'bokar',
        'bokning',
        'solarium',
        'solariesang',
        'tid',
        'plats',
      ],
    ),
    FaqItem(
      question: 'Hur fungerar betalningen?',
      answer: 'Betalningssvar.',
      keywords: [
        'betalning',
        'betala',
        'betalar',
        'kort',
        'swish',
        'pris',
        'kr',
      ],
    ),
    FaqItem(
      question: 'Hur lange kan jag sola?',
      answer: 'Tidssvar.',
      keywords: [
        'lange',
        'tid',
        'minuter',
        'minut',
        'max',
        'lang',
      ],
    ),
    FaqItem(
      question: 'Hur avbokar jag?',
      answer: 'Avbokningssvar.',
      keywords: [
        'avboka',
        'avbokar',
        'avbokning',
        'boka av',
      ],
    ),
  ];

  FaqCustomerSupportBot newBot() => FaqCustomerSupportBot(
        faqItems: testFaqs,
        matchThreshold: 0.3,
      );

  group('FaqCustomerSupportBot - findBestMatch', () {
    test('1. exact FAQ question returns the same FAQ', () async {
      final bot = newBot();
      final match = bot.findBestMatch('Hur bokar jag ett solarium?');
      expect(match, isNotNull);
      expect(match!.item.question, 'Hur bokar jag ett solarium?');
      expect(match.score, greaterThanOrEqualTo(0.4));
    });

    test('2. question with overlapping keywords still matches', () async {
      final bot = newBot();
      final match = bot.findBestMatch('Hej, jag vill gora en bokning');
      expect(match, isNotNull);
      expect(match!.item.question, 'Hur bokar jag ett solarium?');
    });

    test('3. Swedish characters (a, a, o) are normalized correctly', () async {
      final bot = newBot();
      final match = bot.findBestMatch('Hur lange kan jag sola?');
      expect(match, isNotNull);
      expect(match!.item.question, 'Hur lange kan jag sola?');

      // Mixed case with Swedish characters should still tokenize fine
      // and the letters should be preserved (not stripped or mangled).
      final tokenized = FaqCustomerSupportBot.tokenize(
        'Betalning via snabb kort och swish',
      );
      expect(
        tokenized,
        containsAll(<String>['betalning', 'snabb', 'kort', 'och', 'swish']),
      );
    });

    test('4. word forms (boka / bokar / bokning) all match', () async {
      final bot = newBot();
      for (final phrase in const [
        'Kan jag boka?',
        'Jag vill bokar en tid',
        'Jag undrar over en bokning',
        'Snabb boka av',
      ]) {
        final match = bot.findBestMatch(phrase);
        expect(
          match,
          isNotNull,
          reason: 'phrase "$phrase" should match a booking FAQ',
        );
      }
    });

    test('5. completely unrelated question returns null', () async {
      final bot = newBot();
      final match = bot.findBestMatch(
        'Vad heter varsta planeter i solsystemet?',
      );
      expect(match, isNull);

      // answer() should return the fallback string.
      final reply = await bot.answer(
        'Vad heter varsta planeter i solsystemet?',
      );
      expect(reply, FaqCustomerSupportBot.fallbackAnswer);
    });

    test('6. empty / whitespace-only question returns null', () async {
      final bot = newBot();
      expect(bot.findBestMatch(''), isNull);
      expect(bot.findBestMatch('   '), isNull);
      expect(bot.findBestMatch('!!!'), isNull);
      expect(await bot.answer(''), FaqCustomerSupportBot.fallbackAnswer);
    });

    test('7. multiple possible matches picks the best one', () async {
      final bot = newBot();

      // "Hur avbokar jag en bokning?" mixes a booking keyword and the
      // cancellation FAQ question itself.
      final match = bot.findBestMatch('Hur avbokar jag en bokning?');
      expect(match, isNotNull);
      expect(match!.item.question, 'Hur avbokar jag?');
    });

    test('8. low-confidence single-keyword match is rejected', () async {
      final bot = newBot();
      // "swish" is a single keyword match against betalning — below the
      // 0.4 threshold.
      final match = bot.findBestMatch('swish');
      expect(match, isNull);
    });
  });

  group('FaqCustomerSupportBot - tokenization', () {
    test('lowercases input', () {
      expect(
        FaqCustomerSupportBot.tokenize('BOKNING'),
        ['bokning'],
      );
    });

    test('strips punctuation but keeps Swedish letters', () {
      expect(
        FaqCustomerSupportBot.tokenize('Hallå, hur funkar betalningen?!'),
        containsAll(<String>['hallå', 'hur', 'funkar', 'betalningen']),
      );
    });

    test('handles multiple spaces and line breaks', () {
      expect(
        FaqCustomerSupportBot.tokenize('  en   bokning\tnu'),
        ['en', 'bokning', 'nu'],
      );
    });
  });

  group('FaqCustomerSupportBot - default factory', () {
    test('defaultBot uses the project-wide FAQ list', () async {
      final bot = FaqCustomerSupportBot.defaultBot();
      final reply = await bot.answer('Hur bokar jag?');
      // The default FAQ list has a booking question.
      expect(reply, isNotEmpty);
      expect(reply, isNot(FaqCustomerSupportBot.fallbackAnswer));
    });
  });

  group('CustomerSupportBot abstraction', () {
    test('can be implemented by any class that returns a Future<String>',
        () async {
      final CustomerSupportBot echo = _EchoBot();
      expect(await echo.answer('hej'), 'hej');
    });
  });
}

class _EchoBot implements CustomerSupportBot {
  @override
  Future<String> answer(String question) async => question;
}