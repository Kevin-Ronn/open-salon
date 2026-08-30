import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:flutter_stripe/flutter_stripe.dart';

import 'support/kundtjanst_bubble.dart';

const apiBaseUrl = 'http://127.0.0.1:8787';
const purple = Color(0xFF7C3AED);
const lightPurple = Color(0xFFF1EAFE);

/// Per-session capability token storage key. Each session id maps to
/// the token returned by /api/payments/create.
String sessionTokenKey(int sessionId) => 'session_token_$sessionId';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  runApp(const SolariumApp());
}

class SolariumApp extends StatelessWidget {
  const SolariumApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      title: 'Solarium',
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(seedColor: purple),
        scaffoldBackgroundColor: const Color(0xFFF8F7FC),
      ),
      home: const MainNavigation(),
    );
  }
}

class Bed {
  final int id;
  final String name;
  final String status;
  final int locationId;
  final String locationName;
  final String roomName;

  Bed({
    required this.id,
    required this.name,
    required this.status,
    required this.locationId,
    required this.locationName,
    required this.roomName,
  });

  factory Bed.fromJson(Map<String, dynamic> json) {
    return Bed(
      id: json['id'] as int,
      name: json['name'] as String,
      status: json['status'] as String,
      locationId: json['location_id'] as int,
      locationName: json['location_name'] as String,
      roomName: json['room_name'] as String,
    );
  }
}

class SolariumPlats {
  final int id;
  final String namn;
  final List<Bed> solarier;

  SolariumPlats({required this.id, required this.namn, required this.solarier});
}

Future<List<SolariumPlats>> hamtaPlatser() async {
  final svar = await http.get(Uri.parse('$apiBaseUrl/api/solarium/beds'));

  if (svar.statusCode != 200) {
    throw Exception('Kunde inte hämta platser.');
  }

  final data = jsonDecode(svar.body) as Map<String, dynamic>;

  final rawBeds = (data['beds'] as List<dynamic>?) ?? [];

  final beds = rawBeds
      .map((item) => Bed.fromJson(item as Map<String, dynamic>))
      .toList();

  final grupperade = <int, List<Bed>>{};

  for (final bed in beds) {
    grupperade.putIfAbsent(bed.locationId, () => []).add(bed);
  }

  return grupperade.entries.map((entry) {
    final first = entry.value.first;

    return SolariumPlats(
      id: entry.key,
      namn: first.locationName,
      solarier: entry.value,
    );
  }).toList();
}

class MainNavigation extends StatefulWidget {
  const MainNavigation({super.key});

  @override
  State<MainNavigation> createState() => _MainNavigationState();
}

class _MainNavigationState extends State<MainNavigation> {
  int index = 0;

  final pages = const [HemPage(), PlatserPage(), ProfilPage()];

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBody: true,
      body: Stack(
        children: [
          IndexedStack(index: index, children: pages),
          const KundtjanstBubble(),
        ],
      ),
      bottomNavigationBar: Container(
        margin: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        decoration: BoxDecoration(
          color: Colors.white.withValues(alpha: 0.96),
          borderRadius: BorderRadius.circular(26),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(alpha: 0.10),
              blurRadius: 25,
              offset: const Offset(0, 8),
            ),
          ],
        ),
        child: SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceAround,
              children: [
                _NavItem(
                  icon: Icons.home_rounded,
                  label: 'Hem',
                  selected: index == 0,
                  onTap: () {
                    setState(() => index = 0);
                  },
                ),
                _NavItem(
                  icon: Icons.wb_sunny_rounded,
                  label: 'Platser',
                  selected: index == 1,
                  onTap: () {
                    setState(() => index = 1);
                  },
                ),
                _NavItem(
                  icon: Icons.person_rounded,
                  label: 'Profil',
                  selected: index == 2,
                  onTap: () {
                    setState(() => index = 2);
                  },
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _NavItem extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool selected;
  final VoidCallback onTap;

  const _NavItem({
    required this.icon,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final color = selected ? purple : Colors.grey.shade500;

    return Expanded(
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              AnimatedContainer(
                duration: const Duration(milliseconds: 180),
                width: selected ? 48 : 42,
                height: selected ? 30 : 27,
                decoration: BoxDecoration(
                  color: selected ? lightPurple : Colors.transparent,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Icon(icon, color: color, size: selected ? 22 : 21),
              ),
              const SizedBox(height: 2),
              Text(
                label,
                style: TextStyle(
                  color: color,
                  fontSize: 11,
                  fontWeight: selected ? FontWeight.w800 : FontWeight.w600,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class HemPage extends StatefulWidget {
  const HemPage({super.key});

  @override
  State<HemPage> createState() => _HemPageState();
}

class _HemPageState extends State<HemPage> {
  String? senastePlats;
  int? senastePlatsId;

  List<SolariumPlats> platser = [];
  bool laddar = true;

  @override
  void initState() {
    super.initState();
    laddaHem();
  }

  Future<void> laddaHem() async {
    final prefs = await SharedPreferences.getInstance();

    senastePlats = prefs.getString('senaste_plats');
    senastePlatsId = prefs.getInt('senaste_plats_id');

    try {
      platser = await hamtaPlatser();
    } catch (_) {
      platser = [];
    }

    if (!mounted) return;

    setState(() {
      laddar = false;
    });
  }

  Future<void> oppnaPlatser() async {
    if (!mounted) return;

    Navigator.of(
      context,
    ).push(MaterialPageRoute(builder: (_) => const PlatserPage()));
  }

  Future<void> bokaSenaste() async {
    if (senastePlatsId == null) {
      await oppnaPlatser();
      return;
    }

    final plats = platser.where((item) => item.id == senastePlatsId);

    if (plats.isEmpty) {
      await oppnaPlatser();
      return;
    }

    if (!mounted) return;

    Navigator.of(context).push(
      MaterialPageRoute(builder: (_) => PlatsDetaljPage(plats: plats.first)),
    );
  }

  int get antalLediga {
    return platser
        .expand((plats) => plats.solarier)
        .where((bed) => bed.status == 'available')
        .length;
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Stack(
        fit: StackFit.expand,
        children: [
          Image.asset('assets/images/home_beach.png', fit: BoxFit.cover),

          Container(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  Colors.black.withValues(alpha: 0.08),
                  Colors.transparent,
                  const Color(0xFF161222).withValues(alpha: 0.82),
                ],
                stops: const [0.0, 0.42, 1.0],
              ),
            ),
          ),

          SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(22, 18, 22, 0),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 50,
                    height: 50,
                    decoration: BoxDecoration(
                      color: Colors.white.withValues(alpha: 0.90),
                      borderRadius: BorderRadius.circular(17),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: 0.12),
                          blurRadius: 18,
                          offset: const Offset(0, 6),
                        ),
                      ],
                    ),
                    child: const Icon(
                      Icons.wb_sunny_rounded,
                      color: purple,
                      size: 27,
                    ),
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 9,
                    ),
                    decoration: BoxDecoration(
                      color: Colors.black.withValues(alpha: 0.22),
                      borderRadius: BorderRadius.circular(30),
                      border: Border.all(
                        color: Colors.white.withValues(alpha: 0.20),
                      ),
                    ),
                    child: Row(
                      children: [
                        Container(
                          width: 7,
                          height: 7,
                          decoration: const BoxDecoration(
                            color: Color(0xFF4ADE80),
                            shape: BoxShape.circle,
                          ),
                        ),
                        const SizedBox(width: 7),
                        Text(
                          laddar
                              ? 'Kontrollerar'
                              : '$antalLediga ledig${antalLediga == 1 ? 't' : 'a'} nu',
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),

          Positioned(
            left: 22,
            right: 22,
            top: 145,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'REDO FÖR LITE SOL?',
                  style: TextStyle(
                    color: Colors.white.withValues(alpha: 0.82),
                    fontSize: 13,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 2.2,
                  ),
                ),
                const SizedBox(height: 8),
                const Text(
                  'Din soltid.\nDitt val.',
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 42,
                    height: 1.02,
                    fontWeight: FontWeight.w900,
                    letterSpacing: -1.8,
                  ),
                ),
                const SizedBox(height: 13),
                Text(
                  'Boka din soltid på några sekunder.',
                  style: TextStyle(
                    color: Colors.white.withValues(alpha: 0.88),
                    fontSize: 16,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ],
            ),
          ),

          Positioned(
            left: 20,
            right: 20,
            bottom: 128,
            child: senastePlats == null
                ? _HemNyKundCard(onTap: oppnaPlatser, antalLediga: antalLediga)
                : _HemSenasteCard(plats: senastePlats!, onTap: bokaSenaste),
          ),
        ],
      ),
    );
  }
}

class _HemNyKundCard extends StatelessWidget {
  final VoidCallback onTap;
  final int antalLediga;

  const _HemNyKundCard({required this.onTap, required this.antalLediga});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(20, 18, 20, 18),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.96),
        borderRadius: BorderRadius.circular(28),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.18),
            blurRadius: 30,
            offset: const Offset(0, 12),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 42,
                height: 42,
                decoration: BoxDecoration(
                  color: lightPurple,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: const Icon(
                  Icons.wb_sunny_rounded,
                  color: purple,
                  size: 22,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Välkommen',
                      style: TextStyle(
                        fontSize: 19,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      antalLediga > 0
                          ? 'Det finns lediga solarier just nu.'
                          : 'Alla solarier är upptagna just nu.',
                      style: TextStyle(
                        color: Colors.grey.shade600,
                        fontSize: 13,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 16),
          SizedBox(
            width: double.infinity,
            height: 52,
            child: FilledButton(
              onPressed: onTap,
              style: FilledButton.styleFrom(
                backgroundColor: purple,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(17),
                ),
              ),
              child: const Text(
                'Hitta ett solarium',
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _HemSenasteCard extends StatelessWidget {
  final String plats;
  final VoidCallback onTap;

  const _HemSenasteCard({required this.plats, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(20, 18, 20, 18),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.96),
        borderRadius: BorderRadius.circular(28),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.18),
            blurRadius: 30,
            offset: const Offset(0, 12),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'SENAST BESÖKTA',
            style: TextStyle(
              color: Colors.grey.shade500,
              fontSize: 11,
              fontWeight: FontWeight.w800,
              letterSpacing: 1.4,
            ),
          ),
          const SizedBox(height: 7),
          Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Container(
                width: 50,
                height: 50,
                decoration: BoxDecoration(
                  color: lightPurple,
                  borderRadius: BorderRadius.circular(16),
                ),
                child: const Icon(
                  Icons.wb_sunny_rounded,
                  color: purple,
                  size: 25,
                ),
              ),
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      plats,
                      style: const TextStyle(
                        fontSize: 21,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      'Bed 1 · Senaste besöket',
                      style: TextStyle(
                        color: Colors.grey.shade600,
                        fontSize: 13,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 15),
          SizedBox(
            width: double.infinity,
            height: 50,
            child: FilledButton(
              onPressed: onTap,
              style: FilledButton.styleFrom(
                backgroundColor: purple,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(16),
                ),
              ),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: const [
                  Text(
                    'Boka igen',
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                  ),
                  SizedBox(width: 7),
                  Icon(Icons.arrow_forward_rounded, size: 18),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class PlatserPage extends StatefulWidget {
  const PlatserPage({super.key});

  @override
  State<PlatserPage> createState() => _PlatserPageState();
}

class _PlatserPageState extends State<PlatserPage> {
  bool laddar = true;
  String? fel;
  List<SolariumPlats> platser = [];

  @override
  void initState() {
    super.initState();
    hamta();
  }

  Future<void> hamta() async {
    setState(() {
      laddar = true;
      fel = null;
    });

    try {
      final data = await hamtaPlatser();

      if (!mounted) return;

      setState(() {
        platser = data;
        laddar = false;
      });
    } catch (_) {
      if (!mounted) return;

      setState(() {
        fel = 'Kunde inte hämta platser.';
        laddar = false;
      });
    }
  }

  Future<void> oppna(SolariumPlats plats) async {
    final prefs = await SharedPreferences.getInstance();

    await prefs.setString('senaste_plats', plats.namn);

    await prefs.setInt('senaste_plats_id', plats.id);

    if (!mounted) return;

    Navigator.of(
      context,
    ).push(MaterialPageRoute(builder: (_) => BokningPage(plats: plats)));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Platser',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
      ),
      body: laddar
          ? const Center(child: CircularProgressIndicator())
          : fel != null
          ? Center(
              child: FilledButton(
                onPressed: hamta,
                child: const Text('Försök igen'),
              ),
            )
          : RefreshIndicator(
              onRefresh: hamta,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 120),
                children: [
                  Text(
                    'Välj plats',
                    style: TextStyle(fontSize: 15, color: Colors.grey.shade600),
                  ),
                  const SizedBox(height: 16),
                  ...platser.map((plats) {
                    final ledig = plats.solarier.any(
                      (bed) => bed.status == 'available',
                    );

                    return Padding(
                      padding: const EdgeInsets.only(bottom: 14),
                      child: PlatsKort(
                        plats: plats,
                        tillganglig: ledig,
                        onTap: ledig ? () => oppna(plats) : null,
                      ),
                    );
                  }),
                ],
              ),
            ),
    );
  }
}

class PlatsKort extends StatelessWidget {
  final SolariumPlats plats;
  final bool tillganglig;
  final VoidCallback? onTap;

  const PlatsKort({
    super.key,
    required this.plats,
    required this.tillganglig,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final innehall = Container(
      padding: const EdgeInsets.all(21),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: const Color(0xFFE7E2F0)),
      ),
      child: Row(
        children: [
          Container(
            width: 58,
            height: 58,
            decoration: BoxDecoration(
              color: lightPurple,
              borderRadius: BorderRadius.circular(18),
            ),
            child: const Icon(Icons.wb_sunny_rounded, color: purple, size: 30),
          ),
          const SizedBox(width: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  plats.namn,
                  style: const TextStyle(
                    fontSize: 19,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 5),
                const Text(
                  'Bed 1',
                  style: TextStyle(fontSize: 14, color: Color(0xFF6B7280)),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Container(
                      width: 8,
                      height: 8,
                      decoration: BoxDecoration(
                        color: tillganglig
                            ? const Color(0xFF16A34A)
                            : const Color(0xFFDC2626),
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 7),
                    Text(
                      tillganglig ? 'Tillgänglig' : 'Upptagen',
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: tillganglig
                            ? const Color(0xFF15803D)
                            : const Color(0xFFB91C1C),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const Icon(Icons.chevron_right_rounded, color: Color(0xFF9CA3AF)),
        ],
      ),
    );

    if (onTap == null) {
      return Opacity(opacity: 0.55, child: innehall);
    }

    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(22),
        onTap: onTap,
        child: innehall,
      ),
    );
  }
}

class ProfilPage extends StatelessWidget {
  const ProfilPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Profil',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 120),
        children: [
          Container(
            padding: const EdgeInsets.all(24),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(24),
              border: Border.all(color: const Color(0xFFE7E2F0)),
            ),
            child: Column(
              children: [
                Container(
                  width: 82,
                  height: 82,
                  decoration: const BoxDecoration(
                    color: lightPurple,
                    shape: BoxShape.circle,
                  ),
                  child: const Icon(
                    Icons.person_rounded,
                    size: 42,
                    color: purple,
                  ),
                ),
                const SizedBox(height: 16),
                const Text(
                  'Min profil',
                  style: TextStyle(fontSize: 24, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 6),
                Text(
                  'Hantera dina uppgifter, besök och inställningar.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.grey.shade600),
                ),
              ],
            ),
          ),

          const SizedBox(height: 22),

          const Text(
            'Konto',
            style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
          ),

          const SizedBox(height: 10),

          _ProfilRad(
            icon: Icons.person_outline_rounded,
            text: 'Mina uppgifter',
            onTap: () {
              Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const MinaUppgifterPage()),
              );
            },
          ),

          _ProfilRad(
            icon: Icons.history_rounded,
            text: 'Mina besök',
            onTap: () {
              Navigator.of(
                context,
              ).push(MaterialPageRoute(builder: (_) => const MinaBesokPage()));
            },
          ),

          _ProfilRad(
            icon: Icons.receipt_long_rounded,
            text: 'Betalningar',
            onTap: () {
              Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const BetalningarPage()),
              );
            },
          ),

          _ProfilRad(
            icon: Icons.settings_outlined,
            text: 'Inställningar',
            onTap: () {
              Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const InstallningarPage()),
              );
            },
          ),
        ],
      ),
    );
  }
}

class _ProfilRad extends StatelessWidget {
  final IconData icon;
  final String text;
  final VoidCallback onTap;

  const _ProfilRad({
    required this.icon,
    required this.text,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: const Color(0xFFE7E2F0)),
      ),
      child: ListTile(
        leading: Icon(icon, color: purple),
        title: Text(text, style: const TextStyle(fontWeight: FontWeight.w600)),
        trailing: const Icon(Icons.chevron_right_rounded),
        onTap: onTap,
      ),
    );
  }
}

class MinaUppgifterPage extends StatefulWidget {
  const MinaUppgifterPage({super.key});

  @override
  State<MinaUppgifterPage> createState() => _MinaUppgifterPageState();
}

class _MinaUppgifterPageState extends State<MinaUppgifterPage> {
  final namnController = TextEditingController();
  final telefonController = TextEditingController();

  bool sparar = false;
  String? meddelande;

  @override
  void initState() {
    super.initState();
    lasUppgifter();
  }

  @override
  void dispose() {
    namnController.dispose();
    telefonController.dispose();
    super.dispose();
  }

  Future<void> lasUppgifter() async {
    final prefs = await SharedPreferences.getInstance();

    namnController.text = prefs.getString('kund_namn') ?? '';
    telefonController.text = prefs.getString('kund_telefon') ?? '';

    if (mounted) {
      setState(() {});
    }
  }

  Future<void> sparaUppgifter() async {
    final namn = namnController.text.trim();
    final telefon = telefonController.text.trim();

    if (namn.isEmpty) {
      setState(() {
        meddelande = 'Fyll i ditt namn.';
      });
      return;
    }

    if (telefon.isEmpty) {
      setState(() {
        meddelande = 'Fyll i ditt telefonnummer.';
      });
      return;
    }

    setState(() {
      sparar = true;
      meddelande = null;
    });

    final prefs = await SharedPreferences.getInstance();

    await prefs.setString('kund_namn', namn);
    await prefs.setString('kund_telefon', telefon);

    if (!mounted) return;

    setState(() {
      sparar = false;
      meddelande = 'Uppgifterna är sparade.';
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Mina uppgifter',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Container(
            padding: const EdgeInsets.all(22),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(22),
              border: Border.all(color: const Color(0xFFE7E2F0)),
            ),
            child: Column(
              children: [
                Container(
                  width: 76,
                  height: 76,
                  decoration: const BoxDecoration(
                    color: lightPurple,
                    shape: BoxShape.circle,
                  ),
                  child: const Icon(
                    Icons.person_rounded,
                    color: purple,
                    size: 40,
                  ),
                ),
                const SizedBox(height: 14),
                const Text(
                  'Dina uppgifter',
                  style: TextStyle(fontSize: 23, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 6),
                Text(
                  'Dessa uppgifter används vid dina bokningar.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.grey.shade600),
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),
          TextField(
            controller: namnController,
            decoration: _inputDecoration('Namn', Icons.person_outline_rounded),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: telefonController,
            keyboardType: TextInputType.phone,
            decoration: _inputDecoration('Telefonnummer', Icons.phone_outlined),
          ),
          if (meddelande != null) ...[
            const SizedBox(height: 14),
            Text(
              meddelande!,
              style: const TextStyle(
                color: Color(0xFF15803D),
                fontWeight: FontWeight.w600,
              ),
            ),
          ],
          const SizedBox(height: 20),
          SizedBox(
            height: 54,
            child: FilledButton(
              onPressed: sparar ? null : sparaUppgifter,
              style: FilledButton.styleFrom(
                backgroundColor: purple,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(17),
                ),
              ),
              child: sparar
                  ? const SizedBox(
                      width: 22,
                      height: 22,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Text(
                      'Spara uppgifter',
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
            ),
          ),
        ],
      ),
    );
  }
}

class MinaBesokPage extends StatefulWidget {
  const MinaBesokPage({super.key});

  @override
  State<MinaBesokPage> createState() => _MinaBesokPageState();
}

class _MinaBesokPageState extends State<MinaBesokPage> {
  bool laddar = true;
  String? fel;
  List<Map<String, dynamic>> besok = [];

  @override
  void initState() {
    super.initState();
    hamtaBesok();
  }

  Future<void> hamtaBesok() async {
    final prefs = await SharedPreferences.getInstance();
    final kundId = prefs.getInt('kund_id');

    if (kundId == null) {
      if (!mounted) return;

      setState(() {
        laddar = false;
        besok = [];
      });
      return;
    }

    try {
      final svar = await http.get(
        Uri.parse('$apiBaseUrl/api/solarium/sessions?client_id=$kundId'),
      );

      if (svar.statusCode != 200) {
        throw Exception();
      }

      final data = jsonDecode(svar.body) as Map<String, dynamic>;

      final sessions = (data['sessions'] as List<dynamic>? ?? [])
          .map((item) => Map<String, dynamic>.from(item as Map))
          .toList();

      if (!mounted) return;

      setState(() {
        besok = sessions;
        laddar = false;
        fel = null;
      });
    } catch (_) {
      if (!mounted) return;

      setState(() {
        laddar = false;
        fel = 'Kunde inte hämta dina besök.';
      });
    }
  }

  String statusText(String status) {
    switch (status) {
      case 'active':
        return 'Pågående';
      case 'waiting':
        return 'Väntar på dig';
      case 'payment_pending':
        return 'Betalning väntar';
      case 'scheduled':
        return 'Planerad';
      case 'completed':
        return 'Genomförd';
      case 'cancelled':
        return 'Avbruten';
      default:
        return status;
    }
  }

  Color statusColor(String status) {
    switch (status) {
      case 'active':
        return const Color(0xFF15803D);
      case 'waiting':
        return const Color(0xFFB45309);
      case 'payment_pending':
        return const Color(0xFF7C3AED);
      case 'completed':
        return const Color(0xFF2563EB);
      case 'cancelled':
        return const Color(0xFFB91C1C);
      default:
        return Colors.grey.shade600;
    }
  }

  String datum(String value) {
    if (value.length >= 10) {
      return value.substring(0, 10);
    }

    return value;
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Mina besök',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
      ),
      body: laddar
          ? const Center(child: CircularProgressIndicator())
          : fel != null
          ? Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(
                      Icons.cloud_off_rounded,
                      size: 54,
                      color: purple,
                    ),
                    const SizedBox(height: 16),
                    Text(fel!, textAlign: TextAlign.center),
                    const SizedBox(height: 16),
                    FilledButton(
                      onPressed: hamtaBesok,
                      style: FilledButton.styleFrom(backgroundColor: purple),
                      child: const Text('Försök igen'),
                    ),
                  ],
                ),
              ),
            )
          : RefreshIndicator(
              onRefresh: hamtaBesok,
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 120),
                children: [
                  if (besok.isEmpty)
                    _IngaBesok()
                  else
                    ...besok.map(
                      (besok) => Padding(
                        padding: const EdgeInsets.only(bottom: 12),
                        child: InkWell(
                          borderRadius: BorderRadius.circular(20),
                          onTap: () {
                            Navigator.of(context).push(
                              MaterialPageRoute(
                                builder: (_) => BesoksdetaljPage(besok: besok),
                              ),
                            );
                          },
                          child: _BesokKort(
                            besok: besok,
                            statusText: statusText,
                            statusColor: statusColor,
                            datum: datum,
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
    );
  }
}

class _IngaBesok extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(28),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: const Color(0xFFE7E2F0)),
      ),
      child: Column(
        children: [
          Container(
            width: 72,
            height: 72,
            decoration: const BoxDecoration(
              color: lightPurple,
              shape: BoxShape.circle,
            ),
            child: const Icon(Icons.history_rounded, size: 38, color: purple),
          ),
          const SizedBox(height: 16),
          const Text(
            'Inga besök ännu',
            style: TextStyle(fontSize: 23, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 8),
          Text(
            'Dina solsessioner kommer att visas här.',
            textAlign: TextAlign.center,
            style: TextStyle(color: Colors.grey.shade600),
          ),
        ],
      ),
    );
  }
}

class _BesokKort extends StatelessWidget {
  final Map<String, dynamic> besok;
  final String Function(String) statusText;
  final Color Function(String) statusColor;
  final String Function(String) datum;

  const _BesokKort({
    required this.besok,
    required this.statusText,
    required this.statusColor,
    required this.datum,
  });

  @override
  Widget build(BuildContext context) {
    final status = (besok['status'] ?? '').toString();
    final plats = (besok['location_name'] ?? 'Solarium').toString();
    final bed = (besok['bed_name'] ?? 'Bed 1').toString();
    final duration = (besok['duration'] ?? 0).toString();
    final created = (besok['created_at'] ?? '').toString();

    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: const Color(0xFFE7E2F0)),
      ),
      child: Row(
        children: [
          Container(
            width: 52,
            height: 52,
            decoration: BoxDecoration(
              color: lightPurple,
              borderRadius: BorderRadius.circular(16),
            ),
            child: const Icon(Icons.wb_sunny_rounded, color: purple),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  plats,
                  style: const TextStyle(
                    fontSize: 17,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  '$bed · $duration min',
                  style: TextStyle(color: Colors.grey.shade600),
                ),
                const SizedBox(height: 7),
                Row(
                  children: [
                    Text(
                      statusText(status),
                      style: TextStyle(
                        color: statusColor(status),
                        fontSize: 13,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(width: 9),
                    if (created.isNotEmpty)
                      Text(
                        datum(created),
                        style: TextStyle(
                          color: Colors.grey.shade500,
                          fontSize: 12,
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
          const Icon(Icons.chevron_right_rounded, color: Color(0xFF9CA3AF)),
        ],
      ),
    );
  }
}

class BesoksdetaljPage extends StatelessWidget {
  final Map<String, dynamic> besok;

  const BesoksdetaljPage({super.key, required this.besok});

  @override
  Widget build(BuildContext context) {
    final plats = (besok['location_name'] ?? 'Solarium').toString();
    final bed = (besok['bed_name'] ?? 'Bed 1').toString();
    final duration = (besok['duration'] ?? 0).toString();
    final status = (besok['status'] ?? '').toString();
    final created = (besok['created_at'] ?? '').toString();
    final payment = (besok['payment_status'] ?? 'unpaid').toString();

    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Besöksdetalj',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Container(
            padding: const EdgeInsets.all(24),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(24),
              border: Border.all(color: const Color(0xFFE7E2F0)),
            ),
            child: Column(
              children: [
                Container(
                  width: 76,
                  height: 76,
                  decoration: const BoxDecoration(
                    color: lightPurple,
                    shape: BoxShape.circle,
                  ),
                  child: const Icon(
                    Icons.wb_sunny_rounded,
                    color: purple,
                    size: 40,
                  ),
                ),
                const SizedBox(height: 18),
                Text(
                  plats,
                  style: const TextStyle(
                    fontSize: 27,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 5),
                Text(bed, style: TextStyle(color: Colors.grey.shade600)),
                const SizedBox(height: 24),
                _Besoksrad(label: 'Tid', value: '$duration minuter'),
                _Besoksrad(label: 'Status', value: status),
                _Besoksrad(label: 'Betalning', value: payment),
                _Besoksrad(
                  label: 'Bokad',
                  value: created.isEmpty
                      ? '—'
                      : created.substring(
                          0,
                          created.length > 16 ? 16 : created.length,
                        ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _Besoksrad extends StatelessWidget {
  final String label;
  final String value;

  const _Besoksrad({required this.label, required this.value});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 9),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(label, style: TextStyle(color: Colors.grey.shade600)),
          Text(value, style: const TextStyle(fontWeight: FontWeight.w700)),
        ],
      ),
    );
  }
}

class BetalningarPage extends StatelessWidget {
  const BetalningarPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Betalningar',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
      ),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.receipt_long_rounded, size: 64, color: purple),
              const SizedBox(height: 18),
              const Text(
                'Betalningar',
                style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 8),
              Text(
                'Dina betalningar och kvitton kommer att visas här.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Colors.grey.shade600),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class InstallningarPage extends StatefulWidget {
  const InstallningarPage({super.key});

  @override
  State<InstallningarPage> createState() => _InstallningarPageState();
}

class _InstallningarPageState extends State<InstallningarPage> {
  bool aviseringar = true;
  bool ljud = true;
  bool haptik = true;

  String sprak = 'Svenska';

  Future<void> visaSprakval() async {
    final valt = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      backgroundColor: Colors.white,
      builder: (context) {
        return SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Padding(
                padding: EdgeInsets.fromLTRB(20, 8, 20, 14),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                    'Välj språk',
                    style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800),
                  ),
                ),
              ),
              ListTile(
                leading: const Text('🇸🇪', style: TextStyle(fontSize: 24)),
                title: const Text('Svenska'),
                trailing: sprak == 'Svenska'
                    ? const Icon(Icons.check_rounded, color: purple)
                    : null,
                onTap: () {
                  Navigator.pop(context, 'Svenska');
                },
              ),
              ListTile(
                leading: const Text('🇬🇧', style: TextStyle(fontSize: 24)),
                title: const Text('English'),
                trailing: sprak == 'English'
                    ? const Icon(Icons.check_rounded, color: purple)
                    : null,
                onTap: () {
                  Navigator.pop(context, 'English');
                },
              ),
              const SizedBox(height: 8),
            ],
          ),
        );
      },
    );

    if (valt != null && mounted) {
      setState(() {
        sprak = valt;
      });
    }
  }

  void visaEjImplementerad(String rubrik) {
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      backgroundColor: Colors.white,
      builder: (context) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(24, 8, 24, 28),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.info_outline_rounded, size: 44, color: purple),
                const SizedBox(height: 14),
                Text(
                  rubrik,
                  style: const TextStyle(
                    fontSize: 21,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  'Den här funktionen kopplas in när vi bygger nästa del av appen.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.grey.shade600, fontSize: 15),
                ),
                const SizedBox(height: 18),
                SizedBox(
                  width: double.infinity,
                  height: 50,
                  child: FilledButton(
                    onPressed: () => Navigator.pop(context),
                    style: FilledButton.styleFrom(backgroundColor: purple),
                    child: const Text('Stäng'),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Inställningar',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 120),
        children: [
          _InstallationsSektion(
            rubrik: 'APP',
            barn: [
              SwitchListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                secondary: const Icon(
                  Icons.notifications_outlined,
                  color: purple,
                ),
                title: const Text('Aviseringar'),
                subtitle: const Text(
                  'Påminnelser och information om dina bokningar',
                ),
                value: aviseringar,
                onChanged: (value) {
                  setState(() {
                    aviseringar = value;
                  });
                },
              ),
              const Divider(height: 1),
              SwitchListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                secondary: const Icon(Icons.volume_up_outlined, color: purple),
                title: const Text('Ljud'),
                subtitle: const Text('Ljud från appen'),
                value: ljud,
                onChanged: (value) {
                  setState(() {
                    ljud = value;
                  });
                },
              ),
              const Divider(height: 1),
              SwitchListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                secondary: const Icon(Icons.vibration_rounded, color: purple),
                title: const Text('Haptik'),
                subtitle: const Text('Vibrationer vid viktiga händelser'),
                value: haptik,
                onChanged: (value) {
                  setState(() {
                    haptik = value;
                  });
                },
              ),
              const Divider(height: 1),
              ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                leading: const Icon(Icons.language_rounded, color: purple),
                title: const Text('Språk'),
                subtitle: Text(sprak),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: visaSprakval,
              ),
            ],
          ),

          const SizedBox(height: 20),

          _InstallationsSektion(
            rubrik: 'KONTO',
            barn: [
              ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                leading: const Icon(
                  Icons.person_outline_rounded,
                  color: purple,
                ),
                title: const Text('Mina uppgifter'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () {
                  Navigator.of(context).push(
                    MaterialPageRoute(
                      builder: (_) => const MinaUppgifterPage(),
                    ),
                  );
                },
              ),
              const Divider(height: 1),
              ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                leading: const Icon(Icons.logout_rounded, color: purple),
                title: const Text('Logga ut'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () {
                  visaEjImplementerad('Logga ut');
                },
              ),
            ],
          ),

          const SizedBox(height: 20),

          _InstallationsSektion(
            rubrik: 'INFORMATION',
            barn: [
              ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                leading: const Icon(Icons.help_outline_rounded, color: purple),
                title: const Text('Hjälp & kontakt'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () {
                  visaEjImplementerad('Hjälp & kontakt');
                },
              ),
              const Divider(height: 1),
              ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                leading: const Icon(Icons.privacy_tip_outlined, color: purple),
                title: const Text('Integritetspolicy'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () {
                  visaEjImplementerad('Integritetspolicy');
                },
              ),
              const Divider(height: 1),
              ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                leading: const Icon(Icons.description_outlined, color: purple),
                title: const Text('Användarvillkor'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () {
                  visaEjImplementerad('Användarvillkor');
                },
              ),
              const Divider(height: 1),
              ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                leading: const Icon(Icons.info_outline_rounded, color: purple),
                title: const Text('Om appen'),
                subtitle: const Text('Solarium · Version 1.0.0'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () {
                  showAboutDialog(
                    context: context,
                    applicationName: 'Solarium',
                    applicationVersion: '1.0.0',
                    applicationIcon: Container(
                      width: 48,
                      height: 48,
                      decoration: BoxDecoration(
                        color: purple,
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: const Icon(
                        Icons.wb_sunny_rounded,
                        color: Colors.white,
                      ),
                    ),
                  );
                },
              ),
            ],
          ),

          const SizedBox(height: 26),

          Center(
            child: Column(
              children: [
                Text(
                  'Solarium',
                  style: TextStyle(
                    color: Colors.grey.shade500,
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 3),
                Text(
                  'Version 1.0.0',
                  style: TextStyle(color: Colors.grey.shade400, fontSize: 12),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _InstallationsSektion extends StatelessWidget {
  final String rubrik;
  final List<Widget> barn;

  const _InstallationsSektion({required this.rubrik, required this.barn});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(left: 4, bottom: 10),
          child: Text(
            rubrik,
            style: TextStyle(
              fontSize: 12,
              letterSpacing: 1.2,
              fontWeight: FontWeight.w800,
              color: Colors.grey.shade500,
            ),
          ),
        ),
        Container(
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: const Color(0xFFE7E2F0)),
          ),
          child: Column(children: barn),
        ),
      ],
    );
  }
}

class PlatsDetaljPage extends StatelessWidget {
  final SolariumPlats plats;

  const PlatsDetaljPage({super.key, required this.plats});

  @override
  Widget build(BuildContext context) {
    final lediga = plats.solarier
        .where((bed) => bed.status == 'available')
        .toList();

    return Scaffold(
      appBar: AppBar(
        title: Text(
          plats.namn,
          style: const TextStyle(fontWeight: FontWeight.w800),
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
        children: [
          Container(
            height: 190,
            decoration: BoxDecoration(
              color: lightPurple,
              borderRadius: BorderRadius.circular(26),
            ),
            child: const Icon(Icons.wb_sunny_rounded, size: 80, color: purple),
          ),
          const SizedBox(height: 22),
          Text(
            plats.namn,
            style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 7),
          Text(
            'Välj ditt solarium på ${plats.namn}.',
            style: TextStyle(fontSize: 15, color: Colors.grey.shade600),
          ),
          const SizedBox(height: 26),
          const Text(
            'Solarium',
            style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
          ),
          const SizedBox(height: 12),
          ...plats.solarier.map(
            (bed) => Container(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: const Color(0xFFE7E2F0)),
              ),
              child: Row(
                children: [
                  Container(
                    width: 48,
                    height: 48,
                    decoration: BoxDecoration(
                      color: lightPurple,
                      borderRadius: BorderRadius.circular(15),
                    ),
                    child: const Icon(Icons.wb_sunny_rounded, color: purple),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          bed.name,
                          style: const TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          bed.status == 'available'
                              ? 'Tillgänglig'
                              : 'Upptagen',
                          style: TextStyle(
                            color: bed.status == 'available'
                                ? const Color(0xFF15803D)
                                : const Color(0xFFB91C1C),
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ),
                  ),
                  Icon(
                    bed.status == 'available'
                        ? Icons.check_circle_rounded
                        : Icons.lock_rounded,
                    color: bed.status == 'available'
                        ? const Color(0xFF16A34A)
                        : Colors.grey.shade400,
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 18),
          SizedBox(
            height: 56,
            child: FilledButton(
              onPressed: lediga.isEmpty
                  ? null
                  : () {
                      Navigator.of(context).push(
                        MaterialPageRoute(
                          builder: (_) => BokningPage(plats: plats),
                        ),
                      );
                    },
              style: FilledButton.styleFrom(
                backgroundColor: purple,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(17),
                ),
              ),
              child: Text(
                lediga.isEmpty ? 'Inte tillgängligt just nu' : 'Boka solarium',
                style: const TextStyle(
                  fontSize: 17,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class BokningPage extends StatefulWidget {
  final SolariumPlats plats;

  const BokningPage({super.key, required this.plats});

  @override
  State<BokningPage> createState() => _BokningPageState();
}

class _BokningPageState extends State<BokningPage> {
  int tid = 10;
  int? valtBedId;

  final namnController = TextEditingController();
  final telefonController = TextEditingController();

  bool bokar = false;
  String? felmeddelande;

  static const prisPerMinut = 6;

  List<Bed> get ledigaBeds =>
      widget.plats.solarier.where((bed) => bed.status == 'available').toList();

  @override
  void initState() {
    super.initState();

    if (ledigaBeds.isNotEmpty) {
      valtBedId = ledigaBeds.first.id;
    }
  }

  @override
  void dispose() {
    namnController.dispose();
    telefonController.dispose();
    super.dispose();
  }

  Future<int> skapaKund() async {
    final svar = await http.post(
      Uri.parse('$apiBaseUrl/api/clients'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({
        'name': namnController.text.trim(),
        'phone': telefonController.text.trim(),
      }),
    );

    if (svar.statusCode != 201) {
      throw Exception('Kunde inte skapa kund.');
    }

    final data = jsonDecode(svar.body) as Map<String, dynamic>;

    final kund = data['client'] as Map<String, dynamic>;
    final kundId = kund['id'] as int;

    final prefs = await SharedPreferences.getInstance();

    await prefs.setInt('kund_id', kundId);

    await prefs.setString('kund_namn', namnController.text.trim());

    await prefs.setString('kund_telefon', telefonController.text.trim());

    return kundId;
  }

  Future<void> boka() async {
    FocusScope.of(context).unfocus();

    if (namnController.text.trim().isEmpty) {
      setState(() {
        felmeddelande = 'Fyll i ditt namn.';
      });
      return;
    }

    if (telefonController.text.trim().isEmpty) {
      setState(() {
        felmeddelande = 'Fyll i ditt telefonnummer.';
      });
      return;
    }

    if (valtBedId == null) {
      setState(() {
        felmeddelande = 'Inget solarium är tillgängligt.';
      });
      return;
    }

    setState(() {
      bokar = true;
      felmeddelande = null;
    });

    try {
      final kundId = await skapaKund();

      final svar = await http.post(
        Uri.parse('$apiBaseUrl/api/payments/create'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'client_id': kundId,
          'bed_id': valtBedId,
          'location_id': widget.plats.id,
          'duration': tid,
        }),
      );

      final data = jsonDecode(svar.body) as Map<String, dynamic>;

      if (svar.statusCode != 201) {
        throw Exception(data['error'] ?? 'Kunde inte starta betalningen.');
      }

      final publishableKey = data['publishable_key'] as String?;

      final clientSecret = data['client_secret'] as String?;

      final sessionId = data['session_id'] as int?;

      // Capability token returned once by the server. Required by the
      // public session endpoints (GET/:id, PUT/finish) so the customer
      // app can poll and finish its own session without an admin
      // session.
      final sessionToken = data['session_token'] as String?;

      if (publishableKey == null || publishableKey.isEmpty) {
        throw Exception('Stripe publishable key saknas.');
      }

      if (clientSecret == null || clientSecret.isEmpty) {
        throw Exception('Stripe client secret saknas.');
      }

      if (sessionId == null) {
        throw Exception('Betalningssession saknas.');
      }

      if (sessionToken == null || sessionToken.isEmpty) {
        throw Exception('Sessionstoken saknas.');
      }

      Stripe.publishableKey = publishableKey;

      await Stripe.instance.applySettings();

      await Stripe.instance.initPaymentSheet(
        paymentSheetParameters: SetupPaymentSheetParameters(
          paymentIntentClientSecret: clientSecret,
          merchantDisplayName: 'Solarium',
          primaryButtonLabel: 'Betala ${tid * prisPerMinut} kr',
          style: ThemeMode.light,
        ),
      );

      await Stripe.instance.presentPaymentSheet();

      final prefs = await SharedPreferences.getInstance();

      await prefs.setString('senaste_plats', widget.plats.namn);

      await prefs.setInt('senaste_plats_id', widget.plats.id);

      await prefs.setString(sessionTokenKey(sessionId), sessionToken);

      if (!mounted) return;

      Navigator.of(context).pushReplacement(
        MaterialPageRoute(
          builder: (_) => VantarPage(
            sessionId: sessionId,
            sessionToken: sessionToken,
            platsnamn: widget.plats.namn,
            bednamn: 'Bed 1',
            tid: tid,
          ),
        ),
      );
    } on StripeException catch (e) {
      if (!mounted) return;

      setState(() {
        felmeddelande = e.error.localizedMessage ?? 'Betalningen avbröts.';
        bokar = false;
      });
    } catch (e) {
      if (!mounted) return;

      setState(() {
        felmeddelande = e.toString().replaceFirst('Exception: ', '');
        bokar = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final pris = tid * prisPerMinut;

    return Scaffold(
      appBar: AppBar(title: Text(widget.plats.namn)),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
          children: [
            const Text(
              'Boka solarium',
              style: TextStyle(fontSize: 28, fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 8),
            Text(
              'Välj din tid på ${widget.plats.namn}.',
              style: TextStyle(color: Colors.grey.shade600),
            ),
            const SizedBox(height: 24),
            ...ledigaBeds.map(
              (bed) => Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: BedKort(
                  bed: bed,
                  vald: valtBedId == bed.id,
                  onTap: () {
                    setState(() {
                      valtBedId = bed.id;
                    });
                  },
                ),
              ),
            ),
            const SizedBox(height: 18),
            const Text(
              'Välj tid',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 12),
            Tidsvaljare(
              tid: tid,
              onChanged: (nyTid) {
                setState(() {
                  tid = nyTid;
                });
              },
            ),
            const SizedBox(height: 20),
            _PrisKort(pris: pris),
            const SizedBox(height: 24),
            const Text(
              'Dina uppgifter',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: namnController,
              textInputAction: TextInputAction.next,
              decoration: _inputDecoration('Namn', Icons.person_outline),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: telefonController,
              keyboardType: TextInputType.phone,
              decoration: _inputDecoration(
                'Telefonnummer',
                Icons.phone_outlined,
              ),
            ),
            if (felmeddelande != null) ...[
              const SizedBox(height: 14),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: const Color(0xFFFEF2F2),
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Text(
                  felmeddelande!,
                  style: const TextStyle(color: Color(0xFFB91C1C)),
                ),
              ),
            ],
            const SizedBox(height: 20),
            SizedBox(
              height: 56,
              child: FilledButton(
                onPressed: bokar ? null : boka,
                style: FilledButton.styleFrom(
                  backgroundColor: purple,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(17),
                  ),
                ),
                child: bokar
                    ? const SizedBox(
                        width: 22,
                        height: 22,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : Text(
                        'Boka för $pris kr',
                        style: const TextStyle(
                          fontSize: 17,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

InputDecoration _inputDecoration(String label, IconData icon) {
  return InputDecoration(
    labelText: label,
    prefixIcon: Icon(icon),
    filled: true,
    fillColor: Colors.white,
    border: OutlineInputBorder(
      borderRadius: BorderRadius.circular(16),
      borderSide: BorderSide.none,
    ),
  );
}

class _PrisKort extends StatelessWidget {
  final int pris;

  const _PrisKort({required this.pris});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: const Color(0xFFE7E2F0)),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          const Text(
            'Pris',
            style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
          ),
          Text(
            '$pris kr',
            style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w800),
          ),
        ],
      ),
    );
  }
}

class BedKort extends StatelessWidget {
  final Bed bed;
  final bool vald;
  final VoidCallback onTap;

  const BedKort({
    super.key,
    required this.bed,
    required this.vald,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(20),
      child: InkWell(
        borderRadius: BorderRadius.circular(20),
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(20),
            border: Border.all(
              color: vald ? purple : const Color(0xFFE7E2F0),
              width: vald ? 2 : 1,
            ),
          ),
          child: Row(
            children: [
              Container(
                width: 54,
                height: 54,
                decoration: BoxDecoration(
                  color: lightPurple,
                  borderRadius: BorderRadius.circular(17),
                ),
                child: const Icon(Icons.wb_sunny_rounded, color: purple),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      bed.name,
                      style: const TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 4),
                    const Text(
                      'Tillgänglig',
                      style: TextStyle(
                        color: Color(0xFF15803D),
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                ),
              ),
              Icon(
                vald ? Icons.radio_button_checked : Icons.radio_button_off,
                color: vald ? purple : Colors.grey,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class Tidsvaljare extends StatelessWidget {
  final int tid;
  final ValueChanged<int> onChanged;

  const Tidsvaljare({super.key, required this.tid, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    return Container(
      height: 220,
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: const Color(0xFFE7E2F0)),
      ),
      child: Stack(
        children: [
          ListWheelScrollView.useDelegate(
            itemExtent: 52,
            diameterRatio: 1.4,
            perspective: 0.003,
            physics: const FixedExtentScrollPhysics(),
            onSelectedItemChanged: (index) {
              onChanged(index + 1);
            },
            controller: FixedExtentScrollController(initialItem: tid - 1),
            childDelegate: ListWheelChildBuilderDelegate(
              childCount: 60,
              builder: (context, index) {
                final value = index + 1;
                final vald = value == tid;

                return Center(
                  child: Text(
                    '$value min',
                    style: TextStyle(
                      fontSize: vald ? 26 : 18,
                      fontWeight: vald ? FontWeight.w800 : FontWeight.w500,
                      color: vald
                          ? const Color(0xFF111827)
                          : Colors.grey.shade500,
                    ),
                  ),
                );
              },
            ),
          ),
          IgnorePointer(
            child: Center(
              child: Container(
                height: 52,
                decoration: BoxDecoration(
                  border: Border.symmetric(
                    horizontal: BorderSide(
                      color: purple.withValues(alpha: 0.3),
                      width: 2,
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class VantarPage extends StatefulWidget {
  final int sessionId;
  final String? sessionToken;
  final String platsnamn;
  final String bednamn;
  final int tid;

  const VantarPage({
    super.key,
    required this.sessionId,
    this.sessionToken,
    required this.platsnamn,
    required this.bednamn,
    required this.tid,
  });

  @override
  State<VantarPage> createState() => _VantarPageState();
}

class _VantarPageState extends State<VantarPage> {
  Timer? timer;

  @override
  void initState() {
    super.initState();

    kontrolleraSession();

    timer = Timer.periodic(
      const Duration(seconds: 2),
      (_) => kontrolleraSession(),
    );
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  Future<void> kontrolleraSession() async {
    try {
      final headers = <String, String>{};
      if (widget.sessionToken != null && widget.sessionToken!.isNotEmpty) {
        headers['X-Session-Token'] = widget.sessionToken!;
      }
      final svar = await http.get(
        Uri.parse('$apiBaseUrl/api/solarium/sessions/${widget.sessionId}'),
        headers: headers,
      );

      if (svar.statusCode != 200) return;

      final data = jsonDecode(svar.body) as Map<String, dynamic>;

      final session = data['session'] as Map<String, dynamic>?;

      if (session == null || !mounted) return;

      if (session['status'] == 'active') {
        timer?.cancel();

        Navigator.of(context).pushReplacement(
          MaterialPageRoute(
            builder: (_) => AktivSessionPage(
              sessionId: widget.sessionId,
              sessionToken: widget.sessionToken,
              platsnamn: widget.platsnamn,
              bednamn: widget.bednamn,
              tid: widget.tid,
              startedAt: session['started_at'] as String,
            ),
          ),
        );
      }
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(28),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Container(
                  width: 88,
                  height: 88,
                  decoration: const BoxDecoration(
                    color: lightPurple,
                    shape: BoxShape.circle,
                  ),
                  child: const Icon(
                    Icons.wb_sunny_rounded,
                    color: purple,
                    size: 44,
                  ),
                ),
                const SizedBox(height: 28),
                const Text(
                  'Väntar på dig',
                  style: TextStyle(fontSize: 30, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 10),
                Text(
                  'Gå in i ${widget.bednamn} på ${widget.platsnamn}.',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 16, color: Colors.grey.shade600),
                ),
                const SizedBox(height: 28),
                const CircularProgressIndicator(),
                const SizedBox(height: 18),
                const Text(
                  'Din session startar automatiskt när solariet registrerar att du har gått in.',
                  textAlign: TextAlign.center,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class AktivSessionPage extends StatefulWidget {
  final int sessionId;
  final String? sessionToken;
  final String platsnamn;
  final String bednamn;
  final int tid;
  final String startedAt;

  const AktivSessionPage({
    super.key,
    required this.sessionId,
    this.sessionToken,
    required this.platsnamn,
    required this.bednamn,
    required this.tid,
    required this.startedAt,
  });

  @override
  State<AktivSessionPage> createState() => _AktivSessionPageState();
}

class _AktivSessionPageState extends State<AktivSessionPage> {
  Timer? timer;
  int forflutenTid = 0;
  bool avslutar = false;

  @override
  void initState() {
    super.initState();
    uppdateraTid();

    timer = Timer.periodic(const Duration(seconds: 1), (_) => uppdateraTid());
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  void uppdateraTid() {
    final start = DateTime.parse('${widget.startedAt.replaceAll(' ', 'T')}Z');

    final sekunder = DateTime.now().difference(start).inSeconds;

    if (!mounted) return;

    setState(() {
      forflutenTid = sekunder.clamp(0, widget.tid * 60);
    });
  }

  Future<void> avslutaSession() async {
    setState(() {
      avslutar = true;
    });

    try {
      final headers = <String, String>{};
      if (widget.sessionToken != null && widget.sessionToken!.isNotEmpty) {
        headers['X-Session-Token'] = widget.sessionToken!;
      }
      final svar = await http.put(
        Uri.parse(
          '$apiBaseUrl/api/solarium/sessions/${widget.sessionId}/finish',
        ),
        headers: headers,
      );

      if (svar.statusCode != 200) {
        throw Exception('Kunde inte avsluta sessionen.');
      }

      // Token is single-purpose; drop it once the session is finished.
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(sessionTokenKey(widget.sessionId));

      if (!mounted) return;

      Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(builder: (_) => const KlarPage()),
        (route) => false,
      );
    } catch (e) {
      if (!mounted) return;

      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(e.toString())));

      setState(() {
        avslutar = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final kvar = (widget.tid * 60) - forflutenTid;

    final minuter = kvar ~/ 60;
    final sekunder = kvar % 60;

    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            children: [
              const SizedBox(height: 20),
              Text(
                widget.platsnamn,
                style: TextStyle(color: Colors.grey.shade600, fontSize: 15),
              ),
              const SizedBox(height: 8),
              Text(
                widget.bednamn,
                style: const TextStyle(
                  fontSize: 28,
                  fontWeight: FontWeight.w800,
                ),
              ),
              const Spacer(),
              const Text(
                'TID KVAR',
                style: TextStyle(
                  letterSpacing: 2,
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(height: 12),
              Text(
                '${minuter.toString().padLeft(2, '0')}:${sekunder.toString().padLeft(2, '0')}',
                style: const TextStyle(
                  fontSize: 66,
                  fontWeight: FontWeight.w900,
                  letterSpacing: -2,
                ),
              ),
              const Spacer(),
              SizedBox(
                height: 56,
                width: double.infinity,
                child: FilledButton(
                  onPressed: avslutar ? null : avslutaSession,
                  style: FilledButton.styleFrom(backgroundColor: purple),
                  child: avslutar
                      ? const SizedBox(
                          width: 22,
                          height: 22,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : const Text(
                          'Avsluta session',
                          style: TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                ),
              ),
              const SizedBox(height: 10),
            ],
          ),
        ),
      ),
    );
  }
}

class KlarPage extends StatelessWidget {
  const KlarPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(28),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Container(
                  width: 88,
                  height: 88,
                  decoration: const BoxDecoration(
                    color: Color(0xFFDCFCE7),
                    shape: BoxShape.circle,
                  ),
                  child: const Icon(
                    Icons.check_rounded,
                    color: Color(0xFF15803D),
                    size: 48,
                  ),
                ),
                const SizedBox(height: 24),
                const Text(
                  'Session avslutad',
                  style: TextStyle(fontSize: 30, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 10),
                Text(
                  'Tack för ditt besök!',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.grey.shade600, fontSize: 16),
                ),
                const SizedBox(height: 28),
                FilledButton(
                  onPressed: () {
                    Navigator.of(context).pushAndRemoveUntil(
                      MaterialPageRoute(builder: (_) => const MainNavigation()),
                      (route) => false,
                    );
                  },
                  style: FilledButton.styleFrom(backgroundColor: purple),
                  child: const Text('Tillbaka till hem'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
