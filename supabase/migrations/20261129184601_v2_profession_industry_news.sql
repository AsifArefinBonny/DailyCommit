-- The daily news follows the learner's role and industry (owner, 2026-11-30).
alter table app_user add column if not exists profession text;
alter table app_user add column if not exists industry text;

insert into news_source(field, name, url) values
 ('ind-fintech','Google News: fintech tech','https://news.google.com/rss/search?q=(fintech+OR+banking)+(software+OR+technology+OR+AI+OR+outage+OR+%22payment+system%22)+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-ecommerce','Google News: e-commerce tech','https://news.google.com/rss/search?q=(e-commerce+OR+retail)+(technology+OR+platform+OR+AI+OR+outage)+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-healthcare','Google News: health tech','https://news.google.com/rss/search?q=(%22health+tech%22+OR+healthcare+software+OR+%22medical+device+software%22+OR+EHR)+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-telecom','Google News: telecom tech','https://news.google.com/rss/search?q=telecom+(5G+OR+network+OR+software+OR+outage)+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-saas','Google News: SaaS','https://news.google.com/rss/search?q=SaaS+(launch+OR+platform+OR+outage+OR+pricing+OR+AI)+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-gaming','Google News: game development','https://news.google.com/rss/search?q=(%22game+development%22+OR+%22game+engine%22+OR+Unity+OR+Unreal)+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-logistics','Google News: logistics & travel tech','https://news.google.com/rss/search?q=(logistics+OR+airline+OR+travel)+(software+OR+technology+OR+outage+OR+AI)+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-edtech','Google News: edtech','https://news.google.com/rss/search?q=edtech+OR+%22education+technology%22+when:3d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-media','Google News: media tech','https://news.google.com/rss/search?q=(streaming+OR+media)+(technology+OR+platform+OR+outage)+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-government','Google News: govtech','https://news.google.com/rss/search?q=govtech+OR+%22digital+government%22+OR+%22public+sector%22+software+when:3d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-automotive','Google News: automotive & IoT software','https://news.google.com/rss/search?q=(automotive+software+OR+%22connected+car%22+OR+IoT)+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('ind-outsourcing','Google News: IT services','https://news.google.com/rss/search?q=(%22IT+services%22+OR+outsourcing)+(software+OR+AI+OR+hiring)+when:2d&hl=en-US&gl=US&ceid=US:en')
on conflict (url) do nothing;
