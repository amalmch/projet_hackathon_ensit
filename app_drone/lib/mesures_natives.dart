import 'dart:io';

import 'package:flutter/services.dart';

/// Lecture des capteurs Android (MainActivity.kt, canal « pg/mesures ») : batterie, puissance, température, mémoire.
class MesuresNatives {
  static const _canal = MethodChannel('pg/mesures');

  /// {courant_ua, tension_mv, puissance_w, temperature_c, niveau, en_charge, marge_thermique, etat_thermique}
  static Future<Map<String, dynamic>> batterie() async {
    try {
      final m = await _canal.invokeMapMethod<String, dynamic>('batterie');
      return m ?? {};
    } catch (_) {
      return {};
    }
  }

  /// Mémoire du processus en Mo (PSS Android, qui compte aussi la mémoire native de LiteRT).
  static Future<double> memoireMo() async {
    try {
      final kb = await _canal.invokeMethod<int>('memoire_pss_kb');
      if (kb != null && kb > 0) return kb / 1024;
    } catch (_) {}
    return ProcessInfo.currentRss / (1024 * 1024);
  }
}
