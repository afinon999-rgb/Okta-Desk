import React from 'react';
import {Avatar} from './ui.jsx';
import {roleName} from '../roles.js';
import {groupRoster} from './group-members.js';
export function GroupMembers({topic,viewer,people}){
  const roster=groupRoster(topic,viewer,people);
  if(!roster.length)return null;
  return <section aria-label="Участники группы"><h3>Участники группы · {roster.length}</h3><ul className="group-detail-members">{roster.map(({id,person,creator})=><li key={id}>
    <Avatar chat small id={id} version={person?.avatar_version} name={person?.name||'Участник'}/><span>{person?.name||'Участник недоступен'}<small>{creator&&'Создатель группы'}{creator&&person&&' · '}{person&&roleName(person)}</small></span>
  </li>)}</ul></section>;
}
