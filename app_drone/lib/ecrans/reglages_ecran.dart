import 'package:flutter/material.dart';

import '../api.dart';
import '../detecteur.dart';
import '../reglages.dart';

class EcranReglages extends StatefulWidget {
  const EcranReglages({super.key});
  @override
  State<EcranReglages> createState() => _EcranReglagesState();
}

class _EcranReglagesState extends State<EcranReglages> {
  final r = Reglages.instance;
  late final _pc = TextEditingController(text: r.pc);
  String? _test;

  Future<void> _enregistrer() async {
    r.pc = _pc.text.trim();
    await r.enregistrer();
    await Detecteur.liberer(); // le prochain usage recharge le bon modèle
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Réglages enregistrés')));
  }

  Future<void> _tester() async {
    await _enregistrer();
    setState(() => _test = 'Test…');
    try {
      final s = await Api.sante();
      final conf = (s['configuration'] as Map?) ?? {};
      setState(() => _test = 'API joignable · ${s['zones']} zones en mémoire · '
          'LLM ${conf['GROQ_API_KEY'] == true ? 'Groq' : 'secours'} · Telegram ${conf['TELEGRAM_BOT_TOKEN'] == true ? 'oui' : 'non'}');
    } catch (e) {
      setState(() => _test = 'Injoignable : $e\nMême Wi-Fi que le PC ? Pare-feu Windows ouvert sur les ports 8100 et 8000 ?');
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return ListView(padding: const EdgeInsets.all(16), children: [
      Text('Réglages', style: t.headlineSmall),
      const SizedBox(height: 12),
      TextField(
        controller: _pc,
        keyboardType: TextInputType.url,
        decoration: const InputDecoration(
          labelText: 'Adresse IP du PC de la plateforme',
          helperText: 'Sous Windows : ipconfig → « Adresse IPv4 » du Wi-Fi',
          border: OutlineInputBorder(),
        ),
      ),
      const SizedBox(height: 8),
      Row(children: [
        FilledButton(onPressed: _tester, child: const Text('Enregistrer et tester')),
      ]),
      if (_test != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_test!)),
      const Divider(height: 32),
      Text('Modèle YOLO (posidonie / cymodocée)', style: t.titleMedium),
      for (final m in Modeles.chemins.keys)
        RadioListTile<String>(
          value: m,
          groupValue: r.modele,
          onChanged: (v) => setState(() => r.modele = v!),
          title: Text(m),
          subtitle: Text('${Modeles.descriptions[m]} · mAP50-95 test ${Modeles.map5095[m]}'),
        ),
      SwitchListTile(
        value: r.gpu,
        onChanged: (v) => setState(() => r.gpu = v),
        title: const Text('Accélération GPU'),
        subtitle: const Text('Repli automatique sur le CPU si le GPU du téléphone ne prend pas le modèle'),
      ),
      ListTile(
        title: Text('Seuil de confiance : ${(r.seuil * 100).round()} %'),
        subtitle: Slider(value: r.seuil, min: 0.1, max: 0.9, divisions: 16, onChanged: (v) => setState(() => r.seuil = v)),
      ),
      const Divider(height: 32),
      SwitchListTile(
        value: r.positionDeMission,
        onChanged: (v) => setState(() => r.positionDeMission = v),
        title: const Text('Position du point de mission (démo à terre)'),
        subtitle: const Text('Activé : la photo est rattachée au point de mission dans le golfe de Gabès. '
            'Désactivé : vraie position GPS du téléphone (en mer).'),
      ),
      const SizedBox(height: 8),
      FilledButton.tonal(onPressed: _enregistrer, child: const Text('Enregistrer')),
    ]);
  }
}
