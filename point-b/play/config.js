// The web round's settings and its changeable words, in one place.
export const SETTINGS = {
  // Apple's map token for the satellite imagery (MapKit JS). It is made in the Apple developer account, is meant to
  // be public, and works only on pages of robthomasapps.github.io; anywhere else the globe simply stays a globe.
  mapToken: 'eyJraWQiOiJHVzMzRFNaRFJCIiwidHlwIjoiSldUIiwiYWxnIjoiRVMyNTYifQ.eyJpc3MiOiI3RzREUzhQTlpZIiwiaWF0IjoxNzk4NDg0NTM1LCJvcmlnaW4iOiJyb2J0aG9tYXNhcHBzLmdpdGh1Yi5pbyIsInNjb3BlIjoibWFwa2l0X2pzIn0.EAVp_-aohWBPTlvHIHtoKCjfr-nHxYws8r3jOsH4TsLLhYCSHq6mAI3i_Umt8oGYUY7et2tQ51e1JOXz7FCvSA',

  appStore: 'https://apps.apple.com/app/id6848500197',
  openApp: 'pointb://',
  // Where a shared link points. The score rides after the "?" (rules.js, shareQuery).
  page: 'https://robthomasapps.github.io/point-b/play/',

  // The game's server (Firebase project point-b-prod). The key is the public one the site's other pages use.
  firestore: 'https://firestore.googleapis.com/v1/projects/point-b-prod-f5e52/databases/(default)/documents',
  apiKey: 'AIzaSyBIheYZAcFgtxBguyw0eXcDrOUacRUIoJY',
  // Asked only when today's round has no public copy yet (functions/src/webRound.ts).
  webToday: 'https://us-east1-point-b-prod-f5e52.cloudfunctions.net/webToday',

  // What "Share your score" sends. Rob, 28 December 2026: the score card and a link ('card-and-link').
  // 'card' sends the picture alone, as the app's own shares do.
  share: 'card-and-link',
};

export const WORDS = {
  // Rob's line, 28 December 2026.
  scoreHeadline: 'Someone you know probably thinks they can beat you.',
  scoreBody: 'In the app, you and your friends get the same five places and one table a day. There are live duels too, and every place you miss is kept for you to study.',
  // Where the app cannot be had (it is iPhone only).
  elsewhereHeadline: 'Back tomorrow for five more.',
  elsewhereBody: 'A new round every day, right here. The Point B app is on iPhone only for now.',
  landingBody: 'Drop a pin. See how close you got. Five places today, a thousand points to play for.',
  friendBody: 'The same five places they had today. Drop a pin for each one and see how close you get.',
  hintEmpty: 'Tap the map to drop your pin.',
  hintPinned: 'Drag the pin to adjust. Nothing counts until you confirm.',
  cardLine: 'Five places, a thousand points',
};
