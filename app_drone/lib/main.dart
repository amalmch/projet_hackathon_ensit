import 'package:flutter/material.dart';

import 'ecrans/camera.dart';
import 'ecrans/mesures.dart';
import 'ecrans/mission.dart';
import 'ecrans/reglages_ecran.dart';
import 'reglages.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Reglages.instance.charger();
  runApp(const AppDrone());
}

const mer = Color(0xFF0E7490);
const herbe = Color(0xFF1F9D63);

class AppDrone extends StatelessWidget {
  const AppDrone({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'PosidoniaGuard · drone',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(colorSchemeSeed: mer, useMaterial3: true),
        home: const Accueil(),
      );
}

class Accueil extends StatefulWidget {
  const Accueil({super.key});
  @override
  State<Accueil> createState() => _AccueilState();
}

class _AccueilState extends State<Accueil> {
  int _onglet = 0;

  @override
  Widget build(BuildContext context) {
    // Pas d'IndexedStack : quitter l'onglet Caméra libère la caméra (le sélecteur de photos en a besoin).
    final ecrans = [const EcranCamera(), const EcranMission(), const EcranMesures(), const EcranReglages()];
    return Scaffold(
      body: SafeArea(child: ecrans[_onglet]),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _onglet,
        onDestinationSelected: (i) => setState(() => _onglet = i),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.videocam_outlined), selectedIcon: Icon(Icons.videocam), label: 'Caméra'),
          NavigationDestination(icon: Icon(Icons.route_outlined), selectedIcon: Icon(Icons.route), label: 'Mission'),
          NavigationDestination(icon: Icon(Icons.speed_outlined), selectedIcon: Icon(Icons.speed), label: 'Mesures'),
          NavigationDestination(icon: Icon(Icons.settings_outlined), selectedIcon: Icon(Icons.settings), label: 'Réglages'),
        ],
      ),
    );
  }
}
