import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialDoorLockState,
  handleKeypadPress,
  lockDoor,
  tickTimers,
  unlockDoorDirect,
  updateDoorSettings,
  verifyPinAndUnlock,
} from './doorLockEngine';

test('initial state starts LOCKED with Red LED on, Green LED off, Servo at 0°', () => {
  const state = createInitialDoorLockState(1_000_000);
  assert.equal(state.status, 'LOCKED');
  assert.equal(state.redLedOn, true);
  assert.equal(state.greenLedOn, false);
  assert.equal(state.servoAngle, 0);
  assert.equal(state.lcdLine1, 'Enter PIN:');
  assert.equal(state.lcdLine2, '');
});

test('typing valid PIN 1234 and pressing # unlocks door and updates LEDs/Servo/LCD', () => {
  let state = createInitialDoorLockState(1_000_000);
  state = handleKeypadPress(state, '1', 'Keypad', 1_000_100);
  state = handleKeypadPress(state, '2', 'Keypad', 1_000_200);
  state = handleKeypadPress(state, '3', 'Keypad', 1_000_300);
  state = handleKeypadPress(state, '4', 'Keypad', 1_000_400);

  assert.equal(state.pinInput, '1234');
  assert.equal(state.lcdLine2, '****');

  state = handleKeypadPress(state, '#', 'Keypad', 1_000_500);
  assert.equal(state.status, 'UNLOCKED');
  assert.equal(state.redLedOn, false);
  assert.equal(state.greenLedOn, true);
  assert.equal(state.servoAngle, 90);
  assert.equal(state.lcdLine1, 'Access Granted!');
  assert.equal(state.events[0].action, 'UNLOCKED');
});

test('keypad * deletes last digit and C clears all digits', () => {
  let state = createInitialDoorLockState(1_000_000);
  state = handleKeypadPress(state, '1', 'Keypad', 1_000_100);
  state = handleKeypadPress(state, '2', 'Keypad', 1_000_200);
  state = handleKeypadPress(state, '3', 'Keypad', 1_000_300);
  assert.equal(state.pinInput, '123');

  state = handleKeypadPress(state, '*', 'Keypad', 1_000_400);
  assert.equal(state.pinInput, '12');
  assert.equal(state.lcdLine2, '**');

  state = handleKeypadPress(state, 'C', 'Keypad', 1_000_500);
  assert.equal(state.pinInput, '');
  assert.equal(state.lcdLine2, '');
});

test('invalid PIN increments failedAttempts and triggers lockout at threshold', () => {
  let state = createInitialDoorLockState(1_000_000);

  // Attempt 1
  let res = verifyPinAndUnlock(state, '0000', 'Keypad', 1_001_000);
  assert.equal(res.granted, false);
  assert.equal(res.nextState.failedAttempts, 1);
  assert.equal(res.nextState.status, 'LOCKED');
  assert.equal(res.nextState.lcdLine1, 'Wrong PIN!');

  // Attempt 2
  res = verifyPinAndUnlock(res.nextState, '0000', 'Keypad', 1_002_000);
  assert.equal(res.nextState.failedAttempts, 2);

  // Attempt 3 -> Lockout for 15s
  res = verifyPinAndUnlock(res.nextState, '0000', 'Keypad', 1_003_000);
  assert.equal(res.nextState.failedAttempts, 3);
  assert.equal(res.nextState.lcdLine1, 'Max Attempts!');
  assert.equal(res.nextState.events[0].action, 'LOCKOUT');

  // Even valid PIN is rejected during lockout
  const blocked = verifyPinAndUnlock(res.nextState, '1234', 'Keypad', 1_005_000);
  assert.equal(blocked.granted, false);
  assert.equal(blocked.nextState.status, 'LOCKED');

  // After 15s lockout expires via tickTimers
  const recovered = tickTimers(res.nextState, 1_018_500);
  assert.equal(recovered.lockoutUntilMs, null);
  assert.equal(recovered.failedAttempts, 0);
  assert.equal(recovered.lcdLine1, 'Enter PIN:');
});

test('auto-lock timer locks door after configured duration', () => {
  const start = 2_000_000;
  let state = createInitialDoorLockState(start);
  state = unlockDoorDirect(state, 'Web Console', start);
  assert.equal(state.status, 'UNLOCKED');
  assert.equal(state.servoAngle, 90);

  // 4 seconds later -> still unlocked, countdown updates
  state = tickTimers(state, start + 4_000);
  assert.equal(state.status, 'UNLOCKED');
  assert.equal(state.lcdLine2, 'Locks in 6s');

  // 10 seconds later -> automatically locks
  state = tickTimers(state, start + 10_000);
  assert.equal(state.status, 'LOCKED');
  assert.equal(state.servoAngle, 0);
  assert.equal(state.redLedOn, true);
  assert.equal(state.greenLedOn, false);
  assert.equal(state.events[0].action, 'AUTO_LOCKED');
});

test('manual lockDoor and keypad A lock immediately', () => {
  let state = createInitialDoorLockState(3_000_000);
  state = unlockDoorDirect(state, 'Web Console', 3_000_100);
  assert.equal(state.status, 'UNLOCKED');

  state = handleKeypadPress(state, 'A', 'Keypad', 3_001_000);
  assert.equal(state.status, 'LOCKED');
  assert.equal(state.servoAngle, 0);

  state = unlockDoorDirect(state, 'Web Console', 3_002_000);
  state = lockDoor(state, 'Web Console', 3_003_000);
  assert.equal(state.status, 'LOCKED');
});

test('updateDoorSettings validates PIN format and updates rules', () => {
  const state = createInitialDoorLockState(4_000_000);
  const invalid = updateDoorSettings(state, { configuredPin: '12a' }, 4_001_000);
  assert.ok(invalid.error);

  const valid = updateDoorSettings(
    state,
    { configuredPin: '567890', autoLockSeconds: 20 },
    4_002_000
  );
  assert.equal(valid.error, undefined);
  assert.equal(valid.nextState.settings.configuredPin, '567890');
  assert.equal(valid.nextState.settings.autoLockSeconds, 20);
  assert.equal(valid.nextState.events[0].action, 'PIN_CHANGED');
});
