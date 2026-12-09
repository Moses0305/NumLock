export interface PinMappingRow {
  component: string;
  componentPin: string;
  esp32Pin: string;
  wireColor: string;
  notes: string;
}

export const HARDWARE_PIN_MAP: PinMappingRow[] = [
  {
    component: '16x2 I2C LCD',
    componentPin: 'GND / VCC',
    esp32Pin: 'GND / VIN (5V)',
    wireColor: 'Black / Red',
    notes: 'Common ground and 5V supply for LCD backlight',
  },
  {
    component: '16x2 I2C LCD',
    componentPin: 'SDA / SCL',
    esp32Pin: 'GPIO 21 / GPIO 22',
    wireColor: 'Yellow',
    notes: 'Default ESP32 hardware I2C bus (address 0x27)',
  },
  {
    component: 'SG90 Servo Motor',
    componentPin: 'Signal (PWM)',
    esp32Pin: 'GPIO 16',
    wireColor: 'Orange',
    notes: '0° = Locked, 90° = Unlocked (50Hz PWM)',
  },
  {
    component: 'SG90 Servo Motor',
    componentPin: 'VCC / GND',
    esp32Pin: 'VIN (5V) / GND',
    wireColor: 'Red / Black',
    notes: 'Powered from 5V rail with shared ground',
  },
  {
    component: 'Red Status LED',
    componentPin: 'Anode (+ 220Ω)',
    esp32Pin: 'GPIO 26',
    wireColor: 'Red',
    notes: 'HIGH when door is LOCKED or PIN denied',
  },
  {
    component: 'Green Status LED',
    componentPin: 'Anode (+ 220Ω)',
    esp32Pin: 'GPIO 25',
    wireColor: 'Green',
    notes: 'HIGH when door is UNLOCKED',
  },
  {
    component: '4x4 Keypad (Rows)',
    componentPin: 'R1, R2, R3, R4',
    esp32Pin: 'GPIO 32, 33, 27, 14',
    wireColor: 'Green',
    notes: '4 row scan lines (left ribbon on keypad)',
  },
  {
    component: '4x4 Keypad (Cols)',
    componentPin: 'C1, C2, C3, C4',
    esp32Pin: 'GPIO 19, 18, 5, 17',
    wireColor: 'Blue',
    notes: '4 column read lines (right ribbon on keypad)',
  },
];

export function generateEsp32ArduinoSketch(options: {
  serverUrl: string;
  pinCode: string;
  autoLockSeconds: number;
}): string {
  const cleanUrl = options.serverUrl.replace(/\/+$/, '');
  return `/*
 * ESP32 Smart Door Lock Controller (Arduino IDE)
 * Hardware: ESP32 DevKit V1 + 16x2 I2C LCD + 4x4 Keypad + SG90 Servo + Red/Green LEDs
 * Syncs live LOCKED / UNLOCKED state with the web monitor.
 *
 * Libraries required in Arduino Library Manager:
 *  - Keypad (by Mark Stanley, Alexander Brevig)
 *  - LiquidCrystal_I2C (by Frank de Brabander)
 *  - ESP32Servo (by Kevin Harrington)
 *  - ArduinoJson (by Benoit Blanchon)
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <Keypad.h>
#include <ESP32Servo.h>
#include <ArduinoJson.h>

// --- Wi-Fi & Web Monitor Endpoint ---
const char* WIFI_SSID     = "YOUR_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* API_BASE_URL  = "${cleanUrl}";

// --- Pin Definitions (Matches Circuit Schematic) ---
const int RED_LED_PIN   = 26;
const int GREEN_LED_PIN = 25;
const int SERVO_PIN     = 16;

// 4x4 Matrix Keypad
const byte ROWS = 4;
const byte COLS = 4;
char keys[ROWS][COLS] = {
  {'1', '2', '3', 'A'},
  {'4', '5', '6', 'B'},
  {'7', '8', '9', 'C'},
  {'*', '0', '#', 'D'}
};
byte rowPins[ROWS] = {32, 33, 27, 14}; // Green wires
byte colPins[COLS] = {19, 18, 5, 17};  // Blue wires

Keypad keypad = Keypad(makeKeymap(keys), rowPins, colPins, ROWS, COLS);
LiquidCrystal_I2C lcd(0x27, 16, 2);    // SDA=GPIO21, SCL=GPIO22
Servo lockServo;

// --- Lock Configuration ---
String configuredPin = "${options.pinCode}";
unsigned long autoLockDelayMs = ${options.autoLockSeconds * 1000}UL;

bool isUnlocked = false;
String enteredPin = "";
unsigned long unlockedAtMs = 0;
unsigned long lastSyncMs = 0;

void applyLockOutputs(bool unlocked, String line1, String line2) {
  isUnlocked = unlocked;
  digitalWrite(GREEN_LED_PIN, unlocked ? HIGH : LOW);
  digitalWrite(RED_LED_PIN,   unlocked ? LOW  : HIGH);
  lockServo.write(unlocked ? 90 : 0);

  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(line1);
  lcd.setCursor(0, 1);
  lcd.print(line2);
}

void reportStateToApp(const char* action, const char* detail) {
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.begin(String(API_BASE_URL) + "/api/esp32/sync");
  http.addHeader("Content-Type", "application/json");

  StaticJsonDocument<256> doc;
  doc["status"] = isUnlocked ? "UNLOCKED" : "LOCKED";
  doc["servoAngle"] = isUnlocked ? 90 : 0;
  doc["redLedOn"] = !isUnlocked;
  doc["greenLedOn"] = isUnlocked;
  doc["action"] = action;
  doc["detail"] = detail;

  http.POST(doc.as<String>());
  http.end();
}

void pollRemoteCommands() {
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.begin(String(API_BASE_URL) + "/api/lock/state");
  int code = http.GET();
  if (code == 200) {
    StaticJsonDocument<1024> doc;
    if (deserializeJson(doc, http.getString()) == DeserializationError::Ok) {
      const char* remoteStatus = doc["status"];
      bool remoteUnlocked = strcmp(remoteStatus, "UNLOCKED") == 0;
      if (remoteUnlocked != isUnlocked) {
        if (remoteUnlocked) {
          unlockedAtMs = millis();
          applyLockOutputs(true, "Access Granted!", "Remote Unlock");
        } else {
          enteredPin = "";
          applyLockOutputs(false, "Enter PIN:", "");
        }
      }
    }
  }
  http.end();
}

void setup() {
  Serial.begin(115200);
  pinMode(RED_LED_PIN, OUTPUT);
  pinMode(GREEN_LED_PIN, OUTPUT);

  lockServo.attach(SERVO_PIN);
  Wire.begin(21, 22);
  lcd.init();
  lcd.backlight();

  applyLockOutputs(false, "Enter PIN:", "");

  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(400);
    Serial.print(".");
  }
  Serial.println("\\nConnected! IP: " + WiFi.localIP().toString());
  reportStateToApp("LOCKED", "ESP32 booted and connected");
}

void loop() {
  char key = keypad.getKey();
  if (key) {
    if (key == 'A' || (isUnlocked && key == '#')) {
      enteredPin = "";
      applyLockOutputs(false, "Enter PIN:", "");
      reportStateToApp("LOCKED", "Locked from physical keypad");
    } else if (!isUnlocked) {
      if (key == '*') {
        if (enteredPin.length() > 0) enteredPin.remove(enteredPin.length() - 1);
      } else if (key == 'C') {
        enteredPin = "";
      } else if (key == '#') {
        if (enteredPin == configuredPin) {
          unlockedAtMs = millis();
          enteredPin = "";
          applyLockOutputs(true, "Access Granted!", "Door Unlocked");
          reportStateToApp("UNLOCKED", "Valid PIN entered on ESP32 keypad");
        } else {
          enteredPin = "";
          lcd.clear();
          lcd.setCursor(0, 0);
          lcd.print("Wrong PIN!");
          reportStateToApp("DENIED", "Wrong PIN entered on ESP32 keypad");
          delay(1200);
          applyLockOutputs(false, "Enter PIN:", "");
        }
      } else if (isDigit(key) && enteredPin.length() < 8) {
        enteredPin += key;
      }

      if (!isUnlocked && key != '#') {
        lcd.setCursor(0, 1);
        lcd.print("                ");
        lcd.setCursor(0, 1);
        for (unsigned int i = 0; i < enteredPin.length(); i++) lcd.print('*');
      }
    }
  }

  // Auto-lock timer
  if (isUnlocked && autoLockDelayMs > 0 && (millis() - unlockedAtMs >= autoLockDelayMs)) {
    enteredPin = "";
    applyLockOutputs(false, "Enter PIN:", "");
    reportStateToApp("AUTO_LOCKED", "ESP32 auto-lock timer expired");
  }

  // Poll web monitor every 1.5s for remote lock/unlock commands
  if (millis() - lastSyncMs >= 1500) {
    lastSyncMs = millis();
    pollRemoteCommands();
  }
}
`;
}
