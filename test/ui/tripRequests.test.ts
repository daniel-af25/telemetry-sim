/**
 * Issues #42, #43 and #44: which request may change the trip on screen, and what a re-grade keeps
 * (`src/state/tripRequests.ts`).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createTripRequests,
  type GradingSettings,
  type TripRequests,
} from '../../src/state/tripRequests.ts';

describe('trip requests', () => {
  let settings: GradingSettings;
  let trips: TripRequests;

  beforeEach(() => {
    settings = { tripMode: 'road', surfaceGrip: 0.95, calibrationMode: 'auto' };
    trips = createTripRequests(() => settings);
  });

  function loadTrip(csvText = 'A'): void {
    trips.openFile(csvText, `${csvText}.csv`);
    trips.start(`load-${csvText}`);
    trips.accept(`load-${csvText}`);
  }

  it('sends nothing without a trip', () => {
    trips.setPayload(100);
    expect(trips.start('1')).toBeNull();
  });

  it('tells a new trip from the same trip with other limits', () => {
    trips.openFile('A', 'a.csv');
    expect(trips.start('1')).toMatchObject({ csvText: 'A', payloadKg: null });
    expect(trips.accept('1')?.newTrip).toEqual({ fileName: 'a.csv', vehicleDropped: false });

    settings.surfaceGrip = 0.55;
    expect(trips.start('2')).toMatchObject({ csvText: 'A', surfaceGrip: 0.55 });
    expect(trips.accept('2')).toMatchObject({ newTrip: null, payloadKg: null });
  });

  it('a change made while a new file loads still opens that file as a new trip', () => {
    loadTrip('A');
    trips.openFile('B', 'b.csv');
    trips.start('b');
    settings.surfaceGrip = 0.25;
    expect(trips.start('b2')).toMatchObject({ csvText: 'B', surfaceGrip: 0.25 });
    expect(trips.accept('b')).toBeNull();
    expect(trips.accept('b2')?.newTrip?.fileName).toBe('b.csv');
  });

  it('several quick changes end with the last one', () => {
    loadTrip();
    trips.setPayload(100);
    trips.start('1');
    trips.setPayload(200);
    expect(trips.start('2')).toMatchObject({ payloadKg: 200 });
    expect(trips.accept('1')).toBeNull();
    expect(trips.accept('2')).toMatchObject({ newTrip: null, payloadKg: 200 });
    expect(trips.accept('2')).toBeNull();
  });

  it('an error of another request leaves the active one alone', () => {
    trips.openFile('A', 'a.csv');
    trips.start('1');
    expect(trips.refuse('search-7')).toBeNull();
    expect(trips.isActive('1')).toBe(true);
    expect(trips.accept('1')?.newTrip?.fileName).toBe('a.csv');
  });

  it('a refused file changes nothing', () => {
    loadTrip('A');
    trips.selectVehicle(7);
    trips.setPayload(120);
    trips.start('1');
    trips.accept('1');

    trips.openFile('bad', 'bad.csv');
    expect(trips.start('2')).toMatchObject({ vehicleId: undefined, payloadKg: null });
    expect(trips.refuse('2')).toEqual({ regrade: false });
    expect(trips.start('3')).toMatchObject({ csvText: 'A', vehicleId: 7, payloadKg: 120 });
  });

  it.each<[string, () => void]>([
    ['grip', () => (settings.surfaceGrip = 0.55)],
    ['calibration method', () => (settings.calibrationMode = 'recalibrate_raw')],
    ['payload', () => trips.setPayload(200)],
    ['car', () => trips.selectVehicle(3)],
  ])('a %s change that a refused file cancelled is processed again', (_name, change) => {
    loadTrip('A');
    change();
    trips.start('change');
    trips.openFile('bad', 'bad.csv');
    trips.start('file');
    expect(trips.refuse('file')).toEqual({ regrade: true });
    expect(trips.start('again')?.csvText).toBe('A');
    expect(trips.accept('again')?.newTrip).toBeNull();
  });

  it('sends an empty file to be refused, and keeps the trip on screen', () => {
    loadTrip('A');
    trips.openFile('', 'empty.csv');
    expect(trips.start('1')).toMatchObject({ csvText: '' });
    expect(trips.refuse('1')).toEqual({ regrade: false });
    settings.surfaceGrip = 0.25;
    expect(trips.start('2')).toMatchObject({ csvText: 'A', surfaceGrip: 0.25 });
    expect(trips.accept('2')?.newTrip).toBeNull();
  });

  it('says which calibration method the shown trip was asked for, not the latest choice', () => {
    settings.calibrationMode = 'recalibrate_raw';
    trips.openFile('A', 'a.csv');
    trips.start('1');
    settings.calibrationMode = 'auto';
    expect(trips.accept('1')).toMatchObject({ calibrationMode: 'recalibrate_raw' });
  });

  it('a first file that is refused leaves nothing to grade again', () => {
    trips.openFile('bad', 'bad.csv');
    trips.start('1');
    settings.surfaceGrip = 0.55;
    expect(trips.refuse('1')).toEqual({ regrade: false });
    expect(trips.start('2')).toBeNull();
  });

  it('drops the car and payload of the previous trip, but keeps the calibration method', () => {
    loadTrip('A');
    settings.calibrationMode = 'recalibrate_raw';
    trips.selectVehicle(7);
    trips.setPayload(120);
    trips.openFile('B', 'b.csv');
    expect(trips.start('b')).toMatchObject({
      vehicleId: undefined,
      payloadKg: null,
      calibrationMode: 'recalibrate_raw',
    });
    expect(trips.accept('b')).toMatchObject({
      newTrip: { fileName: 'b.csv', vehicleDropped: true },
      payloadKg: null,
    });
  });

  it('a saved trip brings its car and payload, or none, whatever was set before', () => {
    const car = { id: 9, name: 'Car 9' };
    // Chosen before the first trip: a file takes it, a saved trip does not
    trips.selectVehicle(7);
    trips.openFile('A', 'a', { vehicle: null, payloadKg: null });
    expect(trips.start('a')).toMatchObject({ vehicleId: undefined, payloadKg: null });
    expect(trips.accept('a')?.newTrip?.vehicleDropped).toBe(true);

    trips.openFile('B', 'b', { vehicle: car, payloadKg: 0 });
    expect(trips.start('b')).toMatchObject({ vehicleId: 9, payloadKg: 0 });
    expect(trips.accept('b')).toMatchObject({ csvText: 'B', vehicle: car, payloadKg: 0 });
  });

  it('a file chosen before the first saved trip is graded does not take its car', () => {
    const saved = { vehicle: { id: 9, name: 'Car 9' }, payloadKg: 5 };
    trips.openFile('A', 'a', saved);
    trips.start('a');
    trips.openFile('B', 'b.csv');
    expect(trips.start('b')).toMatchObject({ vehicleId: undefined, payloadKg: null });

    trips.selectVehicle(7);
    trips.openFile('A', 'a', saved);
    trips.openFile('B', 'b.csv');
    expect(trips.start('b2')).toMatchObject({ vehicleId: 7 });
  });

  it('says when a saved trip changes the selected car, and not when the car stays', () => {
    trips.selectVehicle(7);
    trips.openFile('A', 'a.csv');
    trips.start('a');
    expect(trips.accept('a')).toMatchObject({ vehicle: { id: 7 }, vehicleReplaced: false });
    trips.openFile('B', 'b', { vehicle: { id: 9, name: 'Car 9' }, payloadKg: null });
    trips.start('b');
    expect(trips.accept('b')).toMatchObject({ vehicle: { id: 9 }, vehicleReplaced: true });
  });

  it('knows the choices for the trip on screen while another one loads', () => {
    loadTrip('A');
    trips.selectVehicle(7, 'Car 7');
    trips.setPayload(120);
    const choices = { vehicle: { id: 7, name: 'Car 7' }, payloadKg: 120 };
    expect(trips.shownChoices()).toEqual(choices);
    trips.openFile('B', 'b.csv');
    expect(trips.shownChoices()).toEqual(choices);
  });

  it('a saved trip that is refused gives the car and payload back', () => {
    loadTrip('A');
    trips.selectVehicle(7);
    trips.setPayload(120);
    trips.start('1');
    trips.accept('1');
    trips.openFile('bad', 'bad', { vehicle: { id: 9, name: '' }, payloadKg: 5 });
    trips.start('2');
    expect(trips.refuse('2')).toEqual({ regrade: false });
    expect(trips.start('3')).toMatchObject({ csvText: 'A', vehicleId: 7, payloadKg: 120 });
  });
});
