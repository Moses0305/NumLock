import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeUsbDevice,
  interpretEsp32SerialLine,
  parseArduinoSketch,
} from './arduinoSketchParser';

const SAMPLE_SKETCH = `
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <Keypad.h>
#include <ESP32Servo.h>

const int redLedPin = 26;
const int greenLedPin = 25;
const int servoPin = 16;
const int buzzerPin = 4;

LiquidCrystal_I2C lcd(0x27, 16, 2);
Servo lockServo;
String correctPIN = "4321";

byte rowPins[4] = {32, 33, 27, 14};
byte colPins[4] = {19, 18, 5, 17};

void setup() {
  Serial.begin(115200);
  lockServo.attach(servoPin);
  Serial.println("System Ready - Door Locked");
}

void loop() {
  if (granted) {
    lockServo.write(90);
    Serial.println("Door Unlocked - Welcome!");
    delay(5000);
    lockServo.write(0);
  }
}
`;

test('parseArduinoSketch extracts pins, PIN code, board type, auto-lock delay, I2C address, and baud rate', () => {
  const parsed = parseArduinoSketch(SAMPLE_SKETCH);
  assert.equal(parsed.hasSetupAndLoop, true);
  assert.equal(parsed.boardType, 'ESP32');
  assert.equal(parsed.detectedPin, '4321');
  assert.equal(parsed.detectedAutoLockSeconds, 5);
  assert.equal(parsed.lcdAddress, '0x27');
  assert.equal(parsed.servoPin, '16');
  assert.equal(parsed.redLedPin, '26');
  assert.equal(parsed.greenLedPin, '25');
  assert.equal(parsed.buzzerPin, '4');
  assert.equal(parsed.unlockedServoAngle, 90);
  assert.deepEqual(parsed.rowPins, ['32', '33', '27', '14']);
  assert.deepEqual(parsed.colPins, ['19', '18', '5', '17']);
  assert.equal(parsed.usesSerial, true);
  assert.equal(parsed.baudRate, 115200);
  assert.equal(parsed.usesWifiHttp, false);
});

test('interpretEsp32SerialLine distinguishes unlocked, locked, denied, PIN config, keypad echoes, and JSON lines', () => {
  const unlock = interpretEsp32SerialLine('Door Unlocked - Welcome!');
  assert.equal(unlock.matched, true);
  assert.equal(unlock.status, 'UNLOCKED');
  assert.equal(unlock.action, 'UNLOCKED');

  const granted = interpretEsp32SerialLine('Access Granted');
  assert.equal(granted.matched, true);
  assert.equal(granted.status, 'UNLOCKED');

  const lock = interpretEsp32SerialLine('System Ready - Door Locked');
  assert.equal(lock.matched, true);
  assert.equal(lock.status, 'LOCKED');
  assert.equal(lock.action, 'LOCKED');

  const denied = interpretEsp32SerialLine('Wrong PIN entered!');
  assert.equal(denied.matched, true);
  assert.equal(denied.status, 'LOCKED');
  assert.equal(denied.action, 'DENIED');

  const keyEcho = interpretEsp32SerialLine('Key pressed: 4');
  assert.equal(keyEcho.matched, false);
  assert.equal(keyEcho.keypadChar, '4');

  const pinEcho = interpretEsp32SerialLine('PIN: 8899');
  assert.equal(pinEcho.matched, false);
  assert.equal(pinEcho.detectedPin, '8899');

  const jsonUnlock = interpretEsp32SerialLine('{"status":"UNLOCKED","servoAngle":180,"detail":"Relay open"}');
  assert.equal(jsonUnlock.matched, true);
  assert.equal(jsonUnlock.status, 'UNLOCKED');
  assert.equal(jsonUnlock.servoAngle, 180);
  assert.equal(jsonUnlock.detail, 'Relay open');
});

test('describeUsbDevice identifies common ESP32 and Arduino USB bridges', () => {
  assert.match(describeUsbDevice({ usbVendorId: 0x10c4 }), /CP210x/);
  assert.match(describeUsbDevice({ usbVendorId: 0x1a86 }), /CH340/);
  assert.match(describeUsbDevice({ usbVendorId: 0x303a }), /ESP32/);
  assert.match(describeUsbDevice({ usbVendorId: 0x2341 }), /Arduino/);
  assert.equal(describeUsbDevice(), 'USB Serial Device');
});
