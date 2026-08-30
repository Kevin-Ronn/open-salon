import 'package:flutter/material.dart';

import '../data/faq_data.dart';
import '../support/customer_support_bot.dart';
import '../support/faq_customer_support_bot.dart';

/// Floating Kundtjanst bubble + chat panel.
///
/// Drop into a widget tree near the top of the app (e.g. inside
/// [MainNavigation]'s `Stack`) and it will float above the rest of the
/// UI. Tap the bubble to expand the panel; tap the minimize button to
/// collapse it again.
///
/// The widget owns no global state — conversation resets on app restart
/// which is fine for the first version.
class KundtjanstBubble extends StatefulWidget {
  /// The support bot the panel talks to. Defaults to the local FAQ bot.
  final CustomerSupportBot bot;

  /// Optional override of the accent color. Defaults to the app's
  /// existing purple.
  final Color accentColor;

  const KundtjanstBubble({
    super.key,
    this.bot = const _DefaultBot(),
    this.accentColor = const Color(0xFF7C3AED),
  });

  @override
  State<KundtjanstBubble> createState() => _KundtjanstBubbleState();
}

class _DefaultBot extends CustomerSupportBot {
  const _DefaultBot();

  @override
  Future<String> answer(String question) {
    return FaqCustomerSupportBot.defaultBot().answer(question);
  }
}

/// One message in the chat history.
class _ChatMessage {
  final String text;
  final _MessageKind kind;

  const _ChatMessage(this.text, this.kind);
}

enum _MessageKind { user, bot }

class _KundtjanstBubbleState extends State<KundtjanstBubble>
    with SingleTickerProviderStateMixin {
  bool _expanded = false;

  final List<_ChatMessage> _messages = [];
  final TextEditingController _inputController = TextEditingController();
  final ScrollController _scrollController = ScrollController();
  final FocusNode _inputFocus = FocusNode();

  late final AnimationController _animation;
  late final Animation<double> _sizeAnimation;
  late final Animation<double> _fadeAnimation;

  @override
  void initState() {
    super.initState();
    _animation = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 260),
    );
    _sizeAnimation = CurvedAnimation(
      parent: _animation,
      curve: Curves.easeOutCubic,
    );
    _fadeAnimation = CurvedAnimation(
      parent: _animation,
      curve: Curves.easeInOut,
    );

    // Initial bot greeting.
    _messages.add(
      const _ChatMessage(
        'Hej! Vad kan jag hjalpa dig med?\n\n'
        'Valj en vanlig fraga nedan eller skriv din egen.',
        _MessageKind.bot,
      ),
    );
  }

  @override
  void dispose() {
    _animation.dispose();
    _inputController.dispose();
    _scrollController.dispose();
    _inputFocus.dispose();
    super.dispose();
  }

  void _toggle() {
    setState(() {
      _expanded = !_expanded;
    });
    if (_expanded) {
      _animation.forward();
    } else {
      _animation.reverse();
      _inputFocus.unfocus();
    }
  }

  Future<void> _ask(String question) async {
    final trimmed = question.trim();
    if (trimmed.isEmpty) return;

    _inputController.clear();
    _inputFocus.unfocus();

    setState(() {
      _messages.add(_ChatMessage(trimmed, _MessageKind.user));
    });
    _scrollToBottom();

    final answer = await widget.bot.answer(trimmed);
    if (!mounted) return;

    setState(() {
      _messages.add(_ChatMessage(answer, _MessageKind.bot));
    });
    _scrollToBottom();
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scrollController.hasClients) return;
      _scrollController.animateTo(
        _scrollController.position.maxScrollExtent,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOut,
      );
    });
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      container: true,
      label: 'Kundtjanst',
      child: Stack(
        alignment: Alignment.bottomRight,
        children: [
          // Expanded panel.
          if (_expanded)
            Positioned(
              right: 12,
              bottom: 12,
              child: SafeArea(
                child: FadeTransition(
                  opacity: _fadeAnimation,
                  child: SizeTransition(
                    sizeFactor: _sizeAnimation,
                    axis: Axis.vertical,
                    child: _buildPanel(context),
                  ),
                ),
              ),
            ),
          // Floating bubble.
          Positioned(
            right: 16,
            bottom: 16,
            child: SafeArea(
              child: _expanded
                  ? const SizedBox.shrink()
                  : _buildBubble(context),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildBubble(BuildContext context) {
    return Semantics(
      button: true,
      label: 'Oppna kundtjanst',
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(28),
          onTap: _toggle,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
            decoration: BoxDecoration(
              color: widget.accentColor,
              borderRadius: BorderRadius.circular(28),
              boxShadow: [
                BoxShadow(
                  color: widget.accentColor.withValues(alpha: 0.35),
                  blurRadius: 20,
                  offset: const Offset(0, 8),
                ),
              ],
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(
                  Icons.chat_bubble_rounded,
                  color: Colors.white,
                  size: 20,
                ),
                const SizedBox(width: 8),
                const Text(
                  'Kundtjanst',
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 15,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildPanel(BuildContext context) {
    final mediaWidth = MediaQuery.of(context).size.width;
    final mediaHeight = MediaQuery.of(context).size.height;
    final isCompact = mediaWidth < 420;

    final panelWidth = mediaWidth < 420
        ? mediaWidth - 24
        : (mediaWidth < 600 ? 360.0 : 380.0);
    final maxHeight = mediaHeight < 640
        ? mediaHeight * 0.85
        : 560.0;

    return Semantics(
      container: true,
      label: 'Kundtjanst panel',
      child: Material(
        elevation: 14,
        color: Colors.white,
        borderRadius: BorderRadius.circular(24),
        clipBehavior: Clip.antiAlias,
        child: SizedBox(
          width: panelWidth,
          height: maxHeight,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _buildHeader(context, isCompact),
              Expanded(
                child: _buildChat(context),
              ),
              _buildFaqChips(context),
              _buildInput(context),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildHeader(BuildContext context, bool isCompact) {
    return Container(
      padding: EdgeInsets.fromLTRB(isCompact ? 16 : 20, 14, 8, 14),
      decoration: BoxDecoration(
        color: widget.accentColor,
      ),
      child: Row(
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.18),
              borderRadius: BorderRadius.circular(12),
            ),
            child: const Icon(
              Icons.support_agent_rounded,
              color: Colors.white,
              size: 20,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                const Text(
                  'Kundtjanst',
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 17,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                Text(
                  'Vi hjalper dig hitta svar',
                  style: TextStyle(
                    color: Colors.white.withValues(alpha: 0.85),
                    fontSize: 12,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ],
            ),
          ),
          Semantics(
            button: true,
            label: 'Stang kundtjanst',
            child: IconButton(
              iconSize: 22,
              visualDensity: VisualDensity.compact,
              onPressed: _toggle,
              icon: const Icon(
                Icons.remove_rounded,
                color: Colors.white,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildChat(BuildContext context) {
    return ListView.builder(
      controller: _scrollController,
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
      itemCount: _messages.length,
      itemBuilder: (context, index) {
        final msg = _messages[index];
        final isUser = msg.kind == _MessageKind.user;
        return _ChatBubble(text: msg.text, isUser: isUser);
      },
    );
  }

  Widget _buildFaqChips(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(bottom: 8, top: 4),
            child: Text(
              'Vanliga fragor',
              style: TextStyle(
                fontSize: 11,
                letterSpacing: 1.2,
                fontWeight: FontWeight.w800,
                color: Colors.grey.shade500,
              ),
            ),
          ),
          SizedBox(
            height: 32,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: faqItems.length,
              separatorBuilder: (_, _) => const SizedBox(width: 8),
              itemBuilder: (context, index) {
                final faq = faqItems[index];
                return _FaqChip(
                  label: faq.question,
                  onTap: () => _ask(faq.question),
                );
              },
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildInput(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: Colors.white,
        border: Border(
          top: BorderSide(color: Colors.grey.shade200),
        ),
      ),
      padding: const EdgeInsets.fromLTRB(12, 8, 8, 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Expanded(
            child: Semantics(
              textField: true,
              label: 'Skriv din fraga',
              child: TextField(
                controller: _inputController,
                focusNode: _inputFocus,
                textInputAction: TextInputAction.send,
                minLines: 1,
                maxLines: 4,
                onSubmitted: _ask,
                decoration: InputDecoration(
                  hintText: 'Skriv din fraga...',
                  filled: true,
                  fillColor: const Color(0xFFF1EAFE),
                  isDense: true,
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 10,
                  ),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(20),
                    borderSide: BorderSide.none,
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(width: 4),
          Semantics(
            button: true,
            label: 'Skicka fraga',
            child: IconButton(
              onPressed: () => _ask(_inputController.text),
              icon: Icon(
                Icons.send_rounded,
                color: widget.accentColor,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ChatBubble extends StatelessWidget {
  final String text;
  final bool isUser;

  const _ChatBubble({required this.text, required this.isUser});

  @override
  Widget build(BuildContext context) {
    final accent = const Color(0xFF7C3AED);
    final userColor = accent;
    final botBg = const Color(0xFFF1EAFE);
    final radius = BorderRadius.only(
      topLeft: const Radius.circular(18),
      topRight: const Radius.circular(18),
      bottomLeft: Radius.circular(isUser ? 18 : 4),
      bottomRight: Radius.circular(isUser ? 4 : 18),
    );

    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        mainAxisAlignment:
            isUser ? MainAxisAlignment.end : MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Flexible(
            child: Container(
              padding: const EdgeInsets.symmetric(
                horizontal: 14,
                vertical: 10,
              ),
              decoration: BoxDecoration(
                color: isUser ? userColor : botBg,
                borderRadius: radius,
              ),
              child: Text(
                text,
                style: TextStyle(
                  color: isUser ? Colors.white : const Color(0xFF111827),
                  fontSize: 14,
                  height: 1.35,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _FaqChip extends StatelessWidget {
  final String label;
  final VoidCallback onTap;

  const _FaqChip({required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: const Color(0xFFF1EAFE),
      borderRadius: BorderRadius.circular(16),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
          child: Text(
            label,
            style: const TextStyle(
              color: Color(0xFF7C3AED),
              fontSize: 12,
              fontWeight: FontWeight.w700,
            ),
          ),
        ),
      ),
    );
  }
}