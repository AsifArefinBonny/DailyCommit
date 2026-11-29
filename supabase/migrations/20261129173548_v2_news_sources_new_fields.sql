insert into news_source(field, name, url) values
 ('frontend','Google News: frontend','https://news.google.com/rss/search?q=React+OR+%22CSS%22+OR+%22web+browser%22+release+OR+frontend+framework+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('frontend','dev.to #webdev','https://dev.to/feed/tag/webdev'),
 ('backend','Google News: backend & APIs','https://news.google.com/rss/search?q=%22API%22+developers+OR+microservices+OR+%22backend%22+framework+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('backend','dev.to #backend','https://dev.to/feed/tag/backend'),
 ('java','Google News: Java','https://news.google.com/rss/search?q=%22Java%22+JDK+OR+Spring+Boot+OR+OpenJDK+when:3d&hl=en-US&gl=US&ceid=US:en'),
 ('java','dev.to #java','https://dev.to/feed/tag/java'),
 ('mobile','Google News: mobile dev','https://news.google.com/rss/search?q=Android+developers+OR+iOS+developers+OR+Flutter+OR+%22React+Native%22+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('mobile','dev.to #mobile','https://dev.to/feed/tag/mobile'),
 ('cloud','Google News: cloud','https://news.google.com/rss/search?q=AWS+OR+Azure+OR+%22Google+Cloud%22+launch+OR+outage+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('cloud','dev.to #cloud','https://dev.to/feed/tag/cloud'),
 ('system-design','Google News: system design','https://news.google.com/rss/search?q=%22system+design%22+OR+%22distributed+systems%22+OR+%22site+reliability%22+when:3d&hl=en-US&gl=US&ceid=US:en'),
 ('system-design','dev.to #systemdesign','https://dev.to/feed/tag/systemdesign'),
 ('product','Google News: agile & product','https://news.google.com/rss/search?q=%22product+management%22+OR+Agile+OR+Scrum+software+teams+when:3d&hl=en-US&gl=US&ceid=US:en'),
 ('product','dev.to #agile','https://dev.to/feed/tag/agile'),
 ('design','Google News: UX design','https://news.google.com/rss/search?q=%22UX+design%22+OR+Figma+OR+%22user+experience%22+design+when:3d&hl=en-US&gl=US&ceid=US:en'),
 ('design','dev.to #ux','https://dev.to/feed/tag/ux')
on conflict (url) do nothing;
