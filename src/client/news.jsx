import React, {useState} from 'react';
import {Archive, ArrowUpRight, BookOpen, MapPin, MessageSquareText, Paperclip} from 'lucide-react';
import {chatRegions} from '../collections.js';
import {goto} from './navigation.js';
import {api, Dialog, FormError, MetaTime} from './ui.jsx';
import './news.css';

function NewsItem({item, open}) {
  const region = chatRegions[item.region];
  return <button type="button" className="bulletin-story" onClick={() => open(item)}>
    <span className="bulletin-dateline">
      {region && <span className="bulletin-location"><MapPin size={14} aria-hidden="true"/>{region}</span>}
      <MetaTime at={item.created_at}/>
    </span>
    {item.body && <span className="bulletin-body">{item.body}</span>}
    {item.file_name && <span className={'bulletin-attachment'+(!item.body?' bulletin-primary-attachment':'')}><Paperclip size={16} aria-hidden="true"/>{item.file_name}</span>}
    {item.material_title && <span className={'bulletin-attachment'+(!item.body&&!item.file_name?' bulletin-primary-attachment':'')}><BookOpen size={16} aria-hidden="true"/>{item.material_title}</span>}
    <span className="bulletin-byline">
      <span>{item.name}</span>
      <span className="bulletin-open" title="Открыть в чате">
        <MessageSquareText size={16} aria-hidden="true"/><span className="bulletin-sr">Открыть в чате</span>
      </span>
    </span>
  </button>;
}


function NewsCover({item, loading, open, region}) {
  const [firstLine, ...rest] = (item?.body || '').trim().split(/\n+/);
  const title = item ? (firstLine || item.file_name || item.material_title || item.topic_title) :
    (loading ? 'Загружаем новости…' : 'Новостей пока нет');
  const summary = rest.join(' ').trim();
  return <div className="bulletin-poster">
    <div className="bulletin-orbit" aria-hidden="true">
      <span className="bulletin-orbit-line"/>
      <span className="bulletin-cup"><img src="/photos/cappuccino.webp" width="560" height="400" decoding="async" alt=""/></span>
    </div>
    <div className="bulletin-lead">
      <h3 className="bulletin-headline">{title}</h3>
      {summary && <p className="bulletin-summary">{summary}</p>}
      {item ? <>
        {firstLine && item.file_name && <span className="bulletin-attachment"><Paperclip size={15} aria-hidden="true"/>{item.file_name}</span>}
        {item.material_title && item.material_title !== title && <span className="bulletin-attachment"><BookOpen size={15} aria-hidden="true"/>{item.material_title}</span>}
        <div className="bulletin-author"><span>{item.name}</span><span>{chatRegions[item.region] || 'Все точки'}</span></div>
        <button type="button" className="bulletin-read" onClick={()=>open(item)}>Читать<span className="bulletin-sr"> новость в чате</span><ArrowUpRight size={17} aria-hidden="true"/></button>
      </> : !loading && <>
        <p className="bulletin-summary bulletin-empty-copy">Здесь появятся объявления руководства для команды.</p>
        <button type="button" className="bulletin-read" aria-label="Открыть объявления" onClick={()=>goto('topics', 'announcements', '', region)}>Объявления<ArrowUpRight size={17} aria-hidden="true"/></button>
      </>}
    </div>
  </div>;
}

export const NewsPanel = React.memo(function NewsPanel({news, region}) {
  const [archive, setArchive] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [latest, ...earlier] = news?.items || [];

  function open(item) {
    setArchive(null);
    goto('topics', item.topic_id, '', chatRegions[item.region] ? item.region : region, item.seq);
  }

  async function more() {
    if (busy || !archive?.cursor) return;
    setBusy(true);
    setError('');
    try {
      const page = await api('news?before=' + archive.cursor);
      setArchive(current => current === archive ? {items: [...current.items, ...page.items], cursor: page.cursor} : current);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="news-panel" aria-labelledby="team-news-heading">
    <div className="bulletin-cover">
      <header className="bulletin-masthead">
        <h2 id="team-news-heading">Новости</h2>
        <div className="bulletin-tools">
          {latest && <MetaTime at={latest.created_at}/>}
          {news?.cursor && <button type="button" className="bulletin-archive-toggle" onClick={() => {setError(''); setArchive(news);}}><Archive size={15} aria-hidden="true"/>Архив<span className="bulletin-sr"> новостей</span></button>}
        </div>
      </header>
      <NewsCover item={latest} loading={!news} open={open} region={region}/>
    </div>
    {earlier.length > 0 && <ul className="bulletin-briefs">{earlier.map(item =>
      <li key={item.seq}><NewsItem item={item} open={open}/></li>)}</ul>}
    {archive && <Dialog title="Архив новостей" onClose={() => setArchive(null)}>
      <div className="bulletin-archive">
        {archive.items.map(item => <NewsItem key={item.seq} item={item} open={open}/>)}
        {archive.cursor && <button type="button" className="button secondary" disabled={busy} onClick={more}>{busy ? 'Загружаем…' : 'Ещё новости'}</button>}
        <FormError message={error}/>
      </div>
    </Dialog>}
  </section>;
});
