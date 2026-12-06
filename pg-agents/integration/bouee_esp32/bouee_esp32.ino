/* PosidoniaGuard · bouée ESP32-WROOM-32D (niveau 3 de détection du phosphogypse) — pour Chaima.

   Toutes les 10 minutes : mesure pH, turbidité, température de l'eau, puis envoie à l'agent Pollution (n8n) :
     POST http://<PC>:5678/webhook/pg-pollution
     {"source":"bouee","bouee":"ESP32-1","lat":..,"lon":..,"ph":..,"turbidite_ntu":..,"temperature":..}
   L'agent décide : pH < 7,6 ou turbidité > 25 NTU → suspicion → le drone part confirmer.

   Capteurs prévus (à adapter) :
     - pH      : module PH-4502C, sortie analogique → GPIO34 (via pont diviseur : la sortie peut dépasser 3,3 V)
     - turbidité : DFRobot SEN0189, sortie analogique → GPIO35 (pont diviseur 5 V → 3,3 V)
     - température : DS18B20 étanche → GPIO4 (résistance 4,7 kΩ vers 3,3 V)
   Bibliothèques : OneWire, DallasTemperature (gestionnaire de bibliothèques Arduino).
   SANS capteurs branchés : mettre SIMULATION à true pour tester la chaîne complète.
*/
#include <WiFi.h>
#include <HTTPClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>

const char* WIFI_SSID = "VOTRE_WIFI";
const char* WIFI_MDP  = "VOTRE_MOT_DE_PASSE";
const char* URL_AGENT = "http://192.168.1.10:5678/webhook/pg-pollution";   // IP du PC qui fait tourner n8n
const float LAT = 33.9200, LON = 10.1060;      // position fixe de la bouée (près de l'émissaire)
const bool  SIMULATION = true;                 // true = valeurs simulées, rejet acide toutes les 3 mesures
const unsigned long PERIODE_MS = 10UL * 60UL * 1000UL;

// Étalonnage : à refaire avec les solutions tampon pH 4 et pH 7.
float PH_PENTE = -5.70, PH_DECALAGE = 21.34;   // pH = pente * tension + décalage (valeurs typiques PH-4502C)
const float DIVISEUR = 1.5;                    // tension réelle = tension lue * DIVISEUR (pont 10k/20k)

OneWire bus(4);
DallasTemperature sondeT(&bus);
int compteur = 0;

float tension(int broche) {
  long s = 0;
  for (int i = 0; i < 20; i++) { s += analogRead(broche); delay(10); }
  return (s / 20.0) * 3.3 / 4095.0 * DIVISEUR;
}

float lirePh()  { return PH_PENTE * tension(34) + PH_DECALAGE; }

float lireNtu() {        // courbe du fabricant SEN0189 (valable entre 2,5 V et 4,2 V)
  float v = tension(35);
  if (v < 2.5) return 3000;
  return max(0.0f, -1120.4f * v * v + 5742.3f * v - 4352.9f);
}

float lireTemp() { sondeT.requestTemperatures(); return sondeT.getTempCByIndex(0); }

void connecter() {
  WiFi.begin(WIFI_SSID, WIFI_MDP);
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) delay(500);
  Serial.println(WiFi.status() == WL_CONNECTED ? "WiFi OK " + WiFi.localIP().toString() : "WiFi en échec");
}

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);
  sondeT.begin();
  connecter();
}

void loop() {
  float ph, ntu, t;
  if (SIMULATION) {
    bool rejet = (++compteur % 3 == 0);
    ph = rejet ? 6.9 : 8.1;  ntu = rejet ? 48 : 6;  t = 21.5;
  } else {
    ph = lirePh(); ntu = lireNtu(); t = lireTemp();
  }
  if (WiFi.status() != WL_CONNECTED) connecter();
  if (WiFi.status() == WL_CONNECTED) {
    HTTPClient http;
    http.begin(URL_AGENT);
    http.addHeader("Content-Type", "application/json");
    char corps[220];
    snprintf(corps, sizeof(corps),
             "{\"source\":\"bouee\",\"bouee\":\"ESP32-1\",\"lat\":%.5f,\"lon\":%.5f,\"ph\":%.2f,\"turbidite_ntu\":%.1f,\"temperature\":%.1f}",
             LAT, LON, ph, ntu, t);
    int code = http.POST(corps);
    Serial.printf("pH %.2f  turbidité %.1f NTU  %.1f °C  → agent : HTTP %d\n", ph, ntu, t, code);
    http.end();
  }
  delay(SIMULATION ? 20000 : PERIODE_MS);
}
