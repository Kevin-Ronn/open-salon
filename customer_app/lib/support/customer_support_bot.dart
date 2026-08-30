/// Abstraction for a customer support bot.
///
/// The Kundtjanst UI depends only on this interface, so the local FAQ
/// bot can later be swapped out for a remote AI bot without touching
/// any UI code.
///
/// Implementations must be safe to call from any isolate; they should
/// not perform I/O on the calling thread unless they explicitly say so.
abstract class CustomerSupportBot {
  const CustomerSupportBot();

  /// Returns the bot's reply to [question].
  ///
  /// The returned string is shown directly to the customer, so it should
  /// be a complete, polite answer in the user's language.
  Future<String> answer(String question);
}