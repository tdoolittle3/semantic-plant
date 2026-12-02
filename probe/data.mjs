// Probe data. Anchors (used to BUILD axes) and test sentences (used to SCORE them)
// are disjoint on purpose.

export const ANCHORS = {
  valence: {
    pos: [
      "I feel wonderful today.", "This made me so happy.", "What a beautiful morning.",
      "I'm grateful for my friends.", "Everything is going great.", "I love this so much.",
      "That was a delightful surprise.", "I'm proud of what we built.", "Life feels good right now.",
      "She has such a kind heart.", "We had the best time together.", "I'm excited and hopeful.",
      "This is exactly what I wanted.", "The kids were laughing all afternoon.", "I feel calm and content.",
      "That news made my whole week.", "It's a joy to work with them.", "I finally feel at peace.",
      "The garden looks gorgeous.", "Thank you, this means a lot.",
    ],
    neg: [
      "I feel terrible today.", "This made me so sad.", "What an awful morning.",
      "I'm tired of everyone letting me down.", "Everything is falling apart.", "I hate this so much.",
      "That was a nasty shock.", "I'm ashamed of how it went.", "Life feels hopeless right now.",
      "He was cruel to me.", "We had a miserable time.", "I'm anxious and scared.",
      "This is the worst outcome.", "The kids were crying all afternoon.", "I feel angry and bitter.",
      "That news ruined my week.", "It's exhausting to work with them.", "I can't stop worrying.",
      "The garden is dead and ruined.", "Leave me alone, I'm done.",
    ],
  },
  energy: {
    pos: [
      "I can't wait, let's go right now!", "My heart is racing.", "This is so thrilling!",
      "We sprinted across the field.", "I'm buzzing with ideas.", "The crowd went wild.",
      "I'm furious and shouting.", "Hurry, it's urgent!", "That was an explosive argument.",
      "I'm bouncing off the walls.", "The music was loud and wild.", "Absolutely incredible, wow!",
    ],
    neg: [
      "I'm sleepy and slow today.", "The afternoon was quiet.", "Nothing much happened.",
      "We sat by the lake in silence.", "I feel drained and tired.", "It was a calm, still evening.",
      "I'm just resting.", "The room was peaceful.", "Slowly sipping tea.",
      "A lazy Sunday.", "Everything felt muted and dull.", "I'm too tired to care.",
    ],
  },
};

// Hand labels: valence -1..1, energy -1..1 (rough, by hand).
export const LABELLED = [
  ["The tomatoes finally ripened and they taste amazing.", 0.8, 0.3],
  ["My boss yelled at me in front of everyone.", -0.8, 0.7],
  ["I'm so excited for the trip next week!", 0.9, 0.9],
  ["The dog died last night.", -1.0, -0.2],
  ["It rained all day and I stayed in.", -0.1, -0.7],
  ["We won the game in the last second!", 0.9, 1.0],
  ["I'm worried the server will crash again.", -0.6, 0.3],
  ["Coffee on the porch, birds singing.", 0.7, -0.5],
  ["This traffic is driving me insane.", -0.7, 0.8],
  ["I passed the exam.", 0.8, 0.4],
  ["I feel lonely in this new city.", -0.7, -0.4],
  ["The meeting was fine, nothing special.", 0.0, -0.4],
  ["My daughter took her first steps today!", 1.0, 0.8],
  ["I broke my phone screen again, ugh.", -0.6, 0.4],
  ["The snow is quiet and beautiful.", 0.7, -0.6],
  ["Nobody showed up to my party.", -0.8, -0.1],
  ["We fixed the bug and shipped on time.", 0.7, 0.5],
  ["I'm bored.", -0.3, -0.8],
  ["The sunset over the mountains was breathtaking.", 0.9, 0.2],
  ["I can't sleep, my mind keeps racing.", -0.5, 0.6],
  ["Grandma's soup always makes me feel better.", 0.8, -0.3],
  ["The car broke down on the highway.", -0.7, 0.5],
  ["I'm nervous about the interview tomorrow.", -0.3, 0.6],
  ["We spent the evening reading by the fire.", 0.7, -0.7],
  ["They cancelled my favourite show.", -0.6, 0.1],
  ["Free pizza in the office!", 0.8, 0.6],
  ["I failed again and I don't know why I try.", -0.9, -0.3],
  ["The new puppy is chaos and I adore him.", 0.8, 0.9],
  ["Paperwork all afternoon.", -0.3, -0.6],
  ["I finally told her how I feel.", 0.5, 0.6],
  ["The flood ruined the basement.", -0.9, 0.4],
  ["A warm bath and an early night.", 0.6, -0.8],
  ["I got the promotion!", 1.0, 0.9],
  ["My knee hurts when I walk.", -0.5, -0.1],
  ["The kids built a fort out of blankets.", 0.8, 0.5],
  ["I'm sick of arguing about money.", -0.7, 0.5],
  ["The library was silent and cozy.", 0.6, -0.8],
  ["Sarcasm: great, another Monday.", -0.5, 0.1],
  ["Planted garlic for next spring.", 0.5, -0.2],
  ["The power went out during the storm.", -0.4, 0.4],
];

// Real-ish stream of writing: several topics, returns to earlier ones,
// a couple of sentences that connect two topics, some repetition.
export const STREAM = `
I planted tomatoes and basil in the raised bed this morning. The soil was still cold but the seedlings looked strong.
Work has been stressful lately. The server crashed twice this week and I was up until two fixing it.
I think I need a better monitoring setup so I hear about crashes before customers do.
The basil is already sprouting new leaves! Tomatoes take longer, maybe another two weeks before flowers.
My dog Juniper dug up half the garden yesterday. She thinks the raised bed is her personal sandbox.
I'm worried about the server again, the disk is almost full and backups are slow.
We should plan a trip to the mountains this summer. Maybe Colorado, somewhere with a lake and no internet.
Juniper would love the mountains, she goes wild for snow and cold water.
Maybe the garden needs a little fence to keep Juniper out of the tomatoes.
I finally fixed the disk issue on the server. Old logs were eating fifty gigabytes.
Why does every outage happen on a Friday night?
The tomatoes have their first yellow flowers today! The basil is getting bushy.
Reading a book about how forests talk to each other through fungus networks. Roots share sugar with neighbouring trees.
That makes me think the garden is more connected than it looks, the basil and tomatoes helping each other under the soil.
The server logs look like a forest too, everything connected and talking all night.
I'm tired. I'm really tired. I need a weekend in the mountains with Juniper and no laptop.
`;
