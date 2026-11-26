function solarAltitude(date, latitude, longitude) {
  const radians = Math.PI / 180;
  const days = date.getTime() / 86400000 - 10957.5;
  const meanLongitude = (280.46 + 0.9856474 * days) % 360;
  const anomaly = (357.528 + 0.9856003 * days) * radians;
  const longitudeSun = (meanLongitude + 1.915 * Math.sin(anomaly)
    + 0.02 * Math.sin(2 * anomaly)) * radians;
  const obliquity = (23.439 - 0.0000004 * days) * radians;
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(longitudeSun));
  const rightAscension = Math.atan2(Math.cos(obliquity) * Math.sin(longitudeSun), Math.cos(longitudeSun));
  const sidereal = (280.46061837 + 360.98564736629 * days + longitude) * radians;
  const hourAngle = sidereal - rightAscension;
  const lat = latitude * radians;
  return Math.asin(Math.sin(lat) * Math.sin(declination)
    + Math.cos(lat) * Math.cos(declination) * Math.cos(hourAngle)) / radians;
}

export function solarPhase(now, latitude, longitude) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())
      || typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90
      || typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return null;
  const altitude = solarAltitude(now, latitude, longitude);
  if (altitude >= 6) return 'Daytime';
  if (altitude < -6) return 'Night';
  const rising = solarAltitude(new Date(now.getTime() + 60000), latitude, longitude) >= altitude;
  if (altitude < -0.833) return rising ? 'Dawn' : 'Dusk';
  return rising ? 'Sunrise' : 'Sunset';
}
