// Public accounts only. Reply counts grow over time, so the notes avoid exact numbers.
export const EXAMPLES = [
  {
    title: 'Start from a reply',
    by: '@Gargron@mastodon.social',
    note: 'A reply inside a small thread by Mastodon\u2019s founder. The X-ray climbs to the root first, then every reply turns out to be reachable.',
    url: 'https://mastodon.social/@Gargron/117842898933977051',
  },
  {
    title: 'A popular thread',
    by: '@TechConnectify@mas.to',
    note: 'Dozens of replies from about forty servers. Many of those servers only answer signed requests, so an anonymous walk misses their replies.',
    url: 'https://mas.to/@TechConnectify/117847626797493168',
  },
  {
    title: 'A root behind signed requests',
    by: '@briankrebs@infosec.exchange',
    note: 'infosec.exchange only answers signed requests, so the walk can\u2019t even start. Sign in to let your own server fetch the replies.',
    url: 'https://infosec.exchange/@briankrebs/117793963588509301',
  },
];
