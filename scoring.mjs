export function validPoint(point) {
  return Number.isFinite(point?.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point?.lng) && Math.abs(point.lng) <= 180;
}

export function scoreGuess(question, guess) {
  if (!guess) return { miles: null, score: 0 };
  const radians = Math.PI / 180;
  const lat1 = guess.lat * radians;
  const lat2 = question.answer.lat * radians;
  const deltaLng = (question.answer.lng - guess.lng) * radians;
  const haversine = Math.sin((lat2 - lat1) / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2;
  const miles = 3958.76 * 2 * Math.asin(Math.sqrt(Math.min(1, haversine)));
  const fraction = (question.zeroCreditMiles - miles) /
    (question.zeroCreditMiles - question.fullCreditMiles);
  return { miles, score: Math.round(100 * Math.max(0, Math.min(1, fraction))) };
}
