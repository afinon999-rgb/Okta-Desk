import React from 'react';
import {BookOpen,ChevronLeft} from 'lucide-react';
import {recipeRegions} from '../shared.js';
import {Empty} from './ui.jsx';
import {RecipeRegions} from './views.jsx';
import {goto} from './navigation.js';

export default function RecipeCatalog({route}) {
  const title = recipeRegions[route.region];
  return <><button type="button" className="archive-back" onClick={()=>goto('materials')}><ChevronLeft size={17}/>Материалы</button>
    {title ? <><div className="recipe-title"><h1>Техкарты · {title}</h1></div>
      <Empty icon={BookOpen} title={route.id ? 'Техкарта удалена' : 'Техкарт пока нет'}/></> : <RecipeRegions/>}
  </>;
}
