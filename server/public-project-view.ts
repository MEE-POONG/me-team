import { paths } from '../shared/icons.ts';
import { escapePublicText as esc, publicProjectCopyPath, publicProjectPath, renderPublicDonate } from '../shared/project-publication.ts';
import { statusLabel, statusOrder } from '../shared/workflow.ts';
import { taskBoardColumn, taskBoardColumnIds, taskBoardColumnTitle, taskBoardDisplayOrder } from '../shared/task-board.ts';
import { linkedWorkspaceText,renderWorkspaceAvatars,renderWorkspaceBoardCard,renderWorkspaceBoardColumn,renderWorkspaceBoardRoster,
  renderWorkspaceChecklistProgress,renderWorkspaceInitials,renderWorkspacePortrait,renderWorkspaceProjectHeader,renderWorkspaceTaskCard,
  renderWorkspaceTaskDocument,renderWorkspaceTaskRow,workspaceProjectColor } from '../shared/workspace-view-markup.ts';
import type { PublicProjectWork, PublicProjectWorkspace, PublicWorkKey, PublicWorkPerson } from './project-publication.ts';

function icon(name:keyof typeof paths,size = 18) {
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}

function statusPill(status:PublicProjectWork['status']) {
  return status ? `<span class="mt-status mt-s-${status}"><i></i>${statusLabel[status]}</span>` : '';
}

function groupWork(items:PublicProjectWork[]) {
  return [...statusOrder,undefined].flatMap(status=>{
    const work = items.filter(item=>item.status === status);
    return work.length ? [{status,work}] : [];
  });
}

function completedWork(items:PublicProjectWork[]) {
  // An unpublished status must not be treated as incomplete.
  if (!items.length || items.some(item=>!item.status)) return undefined;
  return items.filter(item=>item.status === 'done').length;
}

const publicAvatar = renderWorkspacePortrait;
const priorityLabel = {low:'ต่ำ',normal:'ปกติ',high:'สูง'};
const shortDate = new Intl.DateTimeFormat('th-TH',{day:'numeric',month:'short',timeZone:'Asia/Bangkok'});
const commentDate = new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'});
function taskPriority(item:PublicProjectWork) {
  const priority = item.priority;
  return Object.hasOwn(priorityLabel,priority) ? `<span class="mt-priority mt-p-${priority}"><span class="mt-bars" aria-hidden="true"><i></i><i></i><i></i></span>${priorityLabel[priority]}</span>` : '';
}
function taskDue(item:PublicProjectWork) {
  const timestamp = Date.parse(item.dueDate ?? '');
  return Number.isFinite(timestamp) ? `<time class="mt-date" datetime="${esc(item.dueDate)}">${shortDate.format(timestamp)}</time>` : '';
}
function publishedTaskKey(item:PublicProjectWork) {
  return item.taskKey ? `<span class="mt-card-id" title="รหัสการ์ด ${esc(item.taskKey)}">${esc(item.taskKey)}</span>` : '';
}
function peopleRoster(people:PublicWorkPerson[],key:string,title:string) {
  return renderWorkspaceBoardRoster({key,title,people:people.map(person=>({person,label:person.role})),
    portrait:publicAvatar,closeIcon:icon('x',15)});
}

export function renderPublicProjectWorkspace(project:PublicProjectWorkspace,key:string,query:URLSearchParams) {
  const path = publicProjectPath(key);
  const assets = '/api'+path;
  const list = query.get('view') === 'list';
  const live = project.folders !== undefined;
  const folder = project.folders?.find(item=>item.id === query.get('folder'));
  const workByNumber = new Map(project.work.map(item=>[String(item.number),item]));
  const boardNumber = query.get('board');
  const cardNumber = query.get('card');
  const detailNumber = query.get('detail');
  const board = workByNumber.get(boardNumber);
  const card = workByNumber.get(cardNumber);
  const detail = workByNumber.get(detailNumber);
  if ((boardNumber !== null && !board) || (cardNumber !== null && (!board || !card || card.parent !== board.number))
    || (detailNumber !== null && (!detail || card || (board ? detail !== board : detail.parent !== undefined)))) return null;

  const children = new Map<PublicWorkKey | undefined,PublicProjectWork[]>();
  for (const item of project.work) {
    const siblings = children.get(item.parent);
    if (siblings) siblings.push(item);
    else children.set(item.parent,[item]);
  }

  function workPath(selection:Record<string,PublicWorkKey> = {}, asList = list, folderId = folder?.id ?? '') {
    const params = new URLSearchParams(selection);
    if (asList) params.set('view','list');
    if (folderId) params.set('folder',folderId);
    return params.size ? esc(`${path}?${params}`) : path;
  }

  function openWork(item:PublicProjectWork) {
    return item.boardOnly && item.parent !== undefined
      ? workPath({board:item.parent,card:item.number}) : workPath({board:item.number});
  }

  function detailsLink(item:PublicProjectWork,selection:Record<string,PublicWorkKey>,label = 'รายละเอียด',className = 'mt-task-details') {
    return `<a class="${className}" href="${workPath(selection)}" aria-haspopup="dialog" aria-label="${label} · ${esc(item.title)}">
      ${icon('clipboard-list',14)}${label}</a>`;
  }

  function workTree(items:PublicProjectWork[],lineage = new Set<PublicWorkKey>()):string {
    if (!items.length) return '';
    return `<ul class="public-work-tree" role="list">${items.map(item=>{
      if (lineage.has(item.number)) return '';
      const subitems = children.get(item.number) ?? [];
      return `<li><div class="public-work-tree-row"><a href="${openWork(item)}"${item.boardOnly ? ' aria-haspopup="dialog"' : ''}>
        ${icon(item.boardOnly ? 'clipboard-list' : 'columns-3',15)}<span data-work-title>${esc(item.title)}</span></a>${statusPill(item.status)}</div>
        ${subitems.length ? workTree(subitems,new Set([...lineage,item.number])) : ''}</li>`;
    }).join('')}</ul>`;
  }

  function taskName(item:PublicProjectWork) {
    return `<div class="mt-name-stack"><div class="mt-title-line"><a class="mt-title-button" data-public-work-link href="${openWork(item)}">
      <span data-work-title>${esc(item.title)}</span></a></div></div>`;
  }

  function source(item:PublicProjectWork) {
    return `${assets}/work/${encodeURIComponent(item.number)}`;
  }

  function taskCover(item:PublicProjectWork) {
    return item.cover ? `<img class="mt-card-cover" src="${source(item)}/cover" alt="" loading="lazy" draggable="false">` : '';
  }

  function boardRoster(item:PublicProjectWork) {
    const people = new Map(item.people.map(person=>[person.imageUrl ?? person.name,person]));
    const seen = new Set([item.number]);
    const pending = [...(children.get(item.number) ?? [])];
    for (let index = 0; index < pending.length; index++) {
      const child = pending[index];
      if (seen.has(child.number)) continue;
      seen.add(child.number);
      for (const person of child.people) {
        const key = person.imageUrl ?? person.name;
        if (!people.has(key)) people.set(key,person);
      }
      pending.push(...(children.get(child.number) ?? []));
    }
    return [...people.values()];
  }

  function taskTile(item:PublicProjectWork) {
    const cards = children.get(item.number) ?? [];
    const completed = completedWork(cards.length ? cards : [item]);
    const total = cards.length || 1;
    const phase = completed === total ? 'done' : cards.some(child=>child.status && child.status !== 'todo') ? 'doing' : 'todo';
    return renderWorkspaceTaskCard({
      tone:item.status ? `mt-s-${item.status}` : 'public-work-neutral',finished:item.status === 'done',
      attributes:` data-public-search-result data-public-click-open${completed === undefined ? '' : ` data-progress-phase="${phase}"`}`,
      cover:taskCover(item),description:item.description,
      heading:publishedTaskKey(item),name:taskName(item),actions:statusPill(item.status)+detailsLink(item,{detail:item.number}),
      progress:completed === undefined ? `<div class="mt-list-card-progress">${cards.length} การ์ด</div>`
        : `<div class="mt-list-card-progress"><div><span>การ์ดเสร็จแล้ว</span><span>${completed}/${total}</span></div>
          <progress aria-label="การ์ดเสร็จแล้ว" value="${completed}" max="${total}"></progress></div>`,
      metadata:taskDue(item)+taskPriority(item),people:peopleRoster(boardRoster(item),item.number,item.title),
    });
  }

  function taskList(roots:PublicProjectWork[]) {
    const showStatus = roots.some(item=>item.status);
    const showPeople = roots.some(item=>item.people.length || item.board);
    const columns = 1 + Number(showStatus) + (showPeople ? 3 : 0);
    return `<div class="mt-table-wrap public-work-list"><table class="mt-table">
      <thead><tr><th class="mt-task-col" scope="col">ชื่องาน</th>
        ${showStatus ? '<th scope="col">สถานะ</th>' : ''}
        ${showPeople ? '<th class="mt-people-col" scope="col">ผู้รับผิดชอบ</th><th class="mt-due-col" scope="col">กำหนดส่ง</th><th class="mt-priority-col" scope="col">ความสำคัญ</th>' : ''}</tr></thead>
      ${groupWork(roots).map(({status,work})=>`<tbody data-public-search-group>
        ${status ? `<tr class="mt-group-row mt-s-${status}"><th scope="rowgroup" colspan="${columns}"><div class="mt-group-line">${statusPill(status)}</div></th></tr>` : ''}
        ${work.map(item=>renderWorkspaceTaskRow({
          attributes:' data-public-search-result data-public-click-open',
          name:`<div class="public-task-list-title">${publishedTaskKey(item)}${taskName(item)}${detailsLink(item,{detail:item.number})}</div>`,
          cells:(showStatus ? `<td>${statusPill(item.status)}</td>` : '')+(showPeople ? `<td class="mt-people-col">${renderWorkspaceAvatars(item.people,false,publicAvatar)}</td>
            <td class="mt-due-col">${taskDue(item)}</td><td class="mt-priority-col">${taskPriority(item)}</td>` : ''),
        })).join('')}
      </tbody>`).join('')}
    </table></div>`;
  }

  function boardCard(item:PublicProjectWork,current:PublicProjectWork) {
    const url = workPath({board:current.number,card:item.number});
    const priority = taskPriority(item);
    const checklist = item.checklist.filter(entry=>entry.done !== undefined);
    const progress = renderWorkspaceChecklistProgress({done:checklist.filter(entry=>entry.done).length,total:checklist.length});
    const subitems = children.get(item.number) ?? [];
    return renderWorkspaceBoardCard({
      attributes:' data-public-click-open',
      open:`<a class="mt-board-open" data-public-work-link draggable="false" aria-haspopup="dialog" aria-label="${esc(item.title)}" href="${url}">
        ${taskCover(item)}${priority ? `<span class="mt-card-tags">${priority}</span>` : ''}
        <span><strong>${esc(item.title)}${item.blocked ? ' <span class="mt-blocked" title="ติดปัญหา">!</span>' : ''}</strong></span>${progress}</a>`,
      foot:peopleRoster(item.people,item.number,item.title)+(item.dueDate ? `<span>${icon('calendar',13)}${taskDue(item)}</span>` : ''),
      reference:publishedTaskKey(item)+detailsLink(item,{board:current.number,card:item.number})
        +(Number.isFinite(item.storyPoints) ? `<span class="mt-story-points" title="${item.storyPoints} Story Points">${icon('layers',12)} ${item.storyPoints}</span>` : ''),
      children:subitems.length ? `<details class="public-board-subtasks"><summary>งานย่อย · ${subitems.length}</summary>
        ${workTree(subitems,new Set([current.number,item.number]))}</details>` : '',
    });
  }

  function boardSection(current:PublicProjectWork) {
    const cards = children.get(current.number) ?? [];
    const visibleColumns = current.board && taskBoardColumnIds(current.board);
    const group = visibleColumns?.length ? taskBoardDisplayOrder(current.board,visibleColumns).map(id=>({
      id,
      tone:statusOrder.includes(id as PublicProjectWork['status']) ? `mt-s-${id}` : 'mt-s-todo',
      title:`<span class="mt-status"><i></i>${esc(taskBoardColumnTitle(current.board,id) ?? id)}</span>`,
      work:cards.filter(({status,boardPlacement})=>taskBoardColumn({status,boardPlacement},visibleColumns) === id)
        .sort((a,b)=>(a.boardPlacement?.rank ?? Infinity)-(b.boardPlacement?.rank ?? Infinity)),
    })) : groupWork(cards).map(({status,work})=>({
      id:status ?? 'published',
      tone:status ? `mt-s-${status}` : 'public-work-neutral',
      title:statusPill(status) || '<span class="mt-status">การ์ดในบอร์ด</span>',work,
    }));
    const parent = workByNumber.get(String(current.parent));
    const done = completedWork(cards);
    return `<div class="task-board-page">
      <header class="project-heading task-board-heading">
        <div class="task-board-identity"><span class="task-board-symbol" aria-hidden="true">${icon('columns-3',22)}</span><div>
          <h1 id="task-page-title">${esc(current.title)}</h1>
          <div class="task-board-progress">${statusPill(current.status)}
            ${done === undefined ? `<span>${cards.length} การ์ด</span>` : `<span>การ์ดเสร็จแล้ว ${done}/${cards.length}</span>
              <progress aria-label="การ์ดที่เสร็จแล้ว" value="${done}" max="${cards.length}"></progress>`}
          </div></div></div>
        <div class="heading-actions">
          ${parent ? `<a class="secondary" href="${openWork(parent)}">${icon('arrow-left',16)}${esc(parent.title)}</a>` : ''}
          <a class="secondary" href="${workPath()}">กลับโปรเจกต์</a>
          ${detailsLink(current,{board:current.number,detail:current.number},'รายละเอียดงาน','secondary')}
        </div>
      </header>
      <section class="tasks-section" aria-label="บอร์ดงาน">
        ${group.length ? `<div class="viewbar subtask-viewbar"><div class="tabs"><span class="view-tab selected">${icon('columns-3',16)}บอร์ดงาน</span></div></div>
        <div class="mt-view"><div class="mt-board mt-subtask-board${group.length === 1 ? ' public-board-single' : ''}" role="region" aria-label="คอลัมน์บอร์ดงาน" tabindex="0">
          ${group.map(({id,tone,title,work})=>renderWorkspaceBoardColumn({tone,attributes:` data-lane="${esc(id)}"`,title,count:work.length,cards:work.map(item=>boardCard(item,current)).join('')})).join('')}
        </div></div>` : '<p class="form-help">ยังไม่มีการ์ดที่เผยแพร่ในบอร์ดนี้</p>'}
      </section>
    </div>`;
  }

  function projectSection() {
    const allRoots = (children.get(undefined) ?? []).filter(item=>!live || !item.boardOnly);
    const roots = folder ? allRoots.filter(item=>item.folder === folder.id) : allRoots;
    const done = completedWork(allRoots);
    const header = renderWorkspaceProjectHeader({
      symbol:`<span class="project-symbol" style="--project:${workspaceProjectColor(project.color)}" aria-hidden="true">${project.cover ? `<img src="${assets}/cover" alt="">` : icon('folder',22)}</span>`,
      identity:`<h1 id="task-page-title">${esc(project.title)}</h1>
        ${done === undefined ? '' : `<div class="project-completion"><span>เสร็จ ${done} จาก ${allRoots.length} งาน</span><strong>${Math.round(100*done/allRoots.length)}%</strong>
          <progress aria-label="งานในโปรเจกต์ที่เสร็จแล้ว" value="${done}" max="${allRoots.length}"></progress></div>`}
        ${project.people.length ? `<p class="project-assignees"><b>ผู้รับผิดชอบ</b> ${esc(project.people.map(person=>person.name).join(', '))}</p>` : ''}`,
      actions:project.copyable ? `<a class="primary" href="${esc(publicProjectCopyPath(key))}">คัดลอกโปรเจกต์</a>` : '',
    });
    return `${header}
    ${project.summary ? `<section class="project-details-overview" aria-label="ข้อมูลโปรเจกต์"><p class="project-description">${esc(project.summary)}</p></section>` : ''}
    ${project.donate ? renderPublicDonate(project.donate) : ''}
    ${project.donateTest ? `<section class="project-details-overview" aria-label="Donate ผ่าน MeTeam"><a class="secondary"
      href="/donate?${esc(new URLSearchParams({project:key}).toString())}">Donate ผ่าน MeTeam (ทดสอบ)</a></section>` : ''}
    <section class="tasks-section project-tasks task-list-page" aria-labelledby="public-work-title">
      <div class="${live ? 'skeleton-status' : 'section-title'}"><h2 id="public-work-title">รายการงาน</h2><span class="task-total" data-public-work-count aria-live="polite">${roots.length} งาน</span></div>
      ${live ? `<nav class="task-folder-bar" aria-label="โฟลเดอร์งาน">
        <a class="secondary" href="${workPath({},list,'')}"${folder ? '' : ' aria-current="page"'}>${icon('layout-grid',15)}ทุกโฟลเดอร์</a>
        ${project.folders.map(item=>`<a class="secondary" href="${workPath({},list,item.id)}"${folder?.id === item.id ? ' aria-current="page"' : ''}>${icon('users',15)}<span>${esc(item.name)}</span></a>`).join('')}
      </nav>` : ''}
      ${roots.length ? `<div class="task-list-toolbar">
        <label class="global-search task-list-search" data-public-work-search hidden>${icon('search',16)}
          <input type="search" placeholder="ค้นหางาน..." aria-label="ค้นหางานในโปรเจกต์">
        </label>
        <nav class="list-mode public-list-mode" aria-label="รูปแบบรายการ">
          <a href="${workPath({},false)}"${list ? '' : ' aria-current="page"'}>${icon('layout-grid',15)}การ์ด</a>
          <a href="${workPath({},true)}"${list ? ' aria-current="page"' : ''}>${icon('list',15)}ลิสต์</a>
        </nav>
      </div>
      <p class="form-help" role="status" data-public-work-empty hidden>ไม่พบงานที่ตรงกับคำค้น</p>
      <div class="mt-view">${list ? taskList(roots) : `<div class="mt-task-grid">${groupWork(roots).flatMap(({work})=>work).map(taskTile).join('')}</div>`}</div>`
        : `<p class="form-help">${folder ? 'ยังไม่มีงานที่เผยแพร่ในโฟลเดอร์นี้' : 'ยังไม่มีงานที่เผยแพร่'}</p>`}
    </section>`;
  }

  function taskDetails(item:PublicProjectWork) {
    const ancestors:PublicProjectWork[] = [];
    const seen = new Set([item.number]);
    for (let parent = workByNumber.get(String(item.parent)); parent && !seen.has(parent.number); parent = workByNumber.get(String(parent.parent))) {
      ancestors.unshift(parent);
      seen.add(parent.number);
    }
    const nested = children.get(item.number) ?? [];
    const childIds = new Set(nested.map(child=>child.number));
    const rows = item.checklist.filter(entry=>!childIds.has(entry.work));
    const details = project.details?.key === item.number ? project.details : undefined;
    const notes = item.checklist.filter(entry=>entry.work && entry.description);
    const workAssets = source(item);
    const closePath = board ? workPath({board:board.number}) : workPath();
    function attachments(files:NonNullable<typeof details>['files'],base:string) {
      return files.length ? `<ul class="td-attachment-list">${files.map(({id,name})=>`<li class="td-attachment">
        <a class="td-file-link" href="${base}/files/${encodeURIComponent(id)}" download>${icon('clipboard-list',17)}
          <span class="td-file-label">${esc(name)}</span>${icon('arrow-down',16)}</a>
      </li>`).join('')}</ul>` : '';
    }
    const description = details?.html ? `<div class="td-rich-content" data-description-view>${details.html}</div>`
      : details?.description ? `<p class="td-prose" data-description-view>${linkedWorkspaceText(details.description)}</p>` : '';
    const discussion = details?.comments.length ? `<section class="td-section td-activity" aria-labelledby="td-public-comments-title">
      <div class="td-section-head"><h3 id="td-public-comments-title">${icon('message-square',18)}ความคิดเห็น</h3></div>
      <div class="td-activity-panel">${details.comments.map(comment=>{
        const base = `${workAssets}/comments/${encodeURIComponent(comment.id)}`;
        const timestamp = Date.parse(comment.createdAt ?? '');
        const author = comment.name ?? 'ผู้ร่วมงาน';
        const reply = details.comments.some(parent=>parent.id === comment.parentId);
        return `<article class="td-comment${reply ? ' td-reply' : ''}"${reply ? ' data-depth="1"' : ''}><header>
          ${renderWorkspaceInitials(author,false)}<strong>${esc(author)}</strong>
          ${Number.isFinite(timestamp) ? `<time datetime="${esc(comment.createdAt)}">${commentDate.format(timestamp)}</time>` : ''}</header>
          ${comment.html ? `<div class="td-rich-content td-comment-content">${comment.html}</div>` : `<p>${linkedWorkspaceText(comment.body)}</p>`}
          ${comment.image ? `<a class="td-comment-image" href="${base}/image" target="_blank" rel="noopener noreferrer"><img src="${base}/image" alt="รูปแนบความคิดเห็น" loading="lazy"></a>` : ''}
          ${attachments(comment.files,base)}
        </article>`;
      }).join('')}</div></section>` : '';
    return `<dialog class="td-dialog public-task-details" data-mode="detail"${item.parent === undefined ? '' : ' data-subtask'} aria-labelledby="td-title" open>
      <header class="td-top">
        <nav class="td-trail" aria-label="เส้นทางงาน"><a href="${workPath()}">${esc(project.title)}</a>
          ${ancestors.map(parent=>`${icon('chevron-right',13)}<a href="${openWork(parent)}">${esc(parent.title)}</a>`).join('')}
        </nav>
        <div class="td-window-actions"><a class="td-icon-btn" data-public-detail-close href="${closePath}" aria-label="ปิดหน้าต่าง">${icon('x',19)}</a></div>
      </header>
      <div class="td-scroll">${renderWorkspaceTaskDocument({
        cover:item.cover ? `<div class="td-document-cover"><a class="td-cover-link" href="${workAssets}/cover" target="_blank" rel="noopener noreferrer">
          <img class="td-cover" src="${workAssets}/cover" alt="รูปปกงาน ${esc(item.title)}"></a></div>` : '',
        intro:`<header class="td-intro">
          ${item.status ? `<div class="td-heading-row">${publishedTaskKey(item)}${statusPill(item.status)}</div>` : ''}
          <h2 id="td-title" tabindex="-1" autofocus>${esc(item.title)}</h2>
        </header>`,
        sections:`${item.people.length || item.priority || item.startDate || item.dueDate || item.storyPoints !== undefined || item.blocked ? `<dl class="td-meta">
          ${item.people.length ? `<div class="td-property"><dt>${icon('users',16)}คนทำงาน</dt><dd>
            <ul class="public-task-people">${item.people.map(person=>`<li>${publicAvatar(person)}<span>${esc(person.name)} <small>${person.role}</small></span></li>`).join('')}</ul>
          </dd></div>` : ''}
          ${item.priority ? `<div class="td-property"><dt>ความสำคัญ</dt><dd>${taskPriority(item)}</dd></div>` : ''}
          ${item.startDate ? `<div class="td-property"><dt>วันที่เริ่ม</dt><dd>${taskDue({...item,dueDate:item.startDate})}</dd></div>` : ''}
          ${item.dueDate ? `<div class="td-property"><dt>กำหนดส่ง</dt><dd>${taskDue(item)}</dd></div>` : ''}
          ${typeof item.storyPoints === 'number' ? `<div class="td-property"><dt>Story Points</dt><dd>${item.storyPoints}</dd></div>` : ''}
          ${item.blocked ? '<div class="td-property"><dt>สถานะเพิ่มเติม</dt><dd>ติดปัญหา</dd></div>' : ''}
        </dl>` : ''}
        ${description ? `<section class="td-section td-document-description" aria-labelledby="td-description-label">
          <div class="td-section-head"><h3 id="td-description-label">${icon('clipboard-list',18)}รายละเอียด</h3></div>
          <div data-description-panel>${description}</div></section>` : ''}
        ${details?.files.length ? `<section class="td-section td-task-attachments" aria-labelledby="td-files-title">
          <div class="td-section-head"><h3 id="td-files-title">${icon('link',18)}ไฟล์แนบ</h3></div>
          ${attachments(details.files,workAssets)}</section>` : ''}
        ${rows.length || (item.boardOnly && nested.length) ? `<section class="td-section td-checklist" aria-labelledby="td-checklist-title">
          <div class="td-section-head"><h3 id="td-checklist-title">${icon('list-checks',18)}เช็กลิสต์</h3></div>
          <ul class="td-checklist-items">
            ${(item.boardOnly ? nested : []).map(child=>`<li><div class="td-checklist-item-content">
              <div class="td-checklist-child">${child.status ? `<input type="checkbox" disabled${child.status === 'done' ? ' checked' : ''} aria-label="${esc('สถานะงานย่อย '+child.title)}">` : icon('columns-3',16)}
                <a class="td-checklist-link" href="${openWork(child)}"><span>${esc(child.title)}</span></a>${statusPill(child.status)}</div>
              ${notes.filter(entry=>entry.work === child.number).map(entry=>`<div class="td-checklist-note"><p>${linkedWorkspaceText(entry.description)}</p></div>`).join('')}
            </div></li>`).join('')}
            ${rows.map(entry=>`<li><div class="td-checklist-item-content"><div class="td-checklist-child">${entry.done === undefined ? icon('list-checks',16)
              : `<input type="checkbox" disabled${entry.done ? ' checked' : ''} aria-label="${esc(entry.title)}">`}
              ${entry.work === undefined ? `<span>${esc(entry.title)}</span>` : `<a class="td-checklist-link" href="${openWork(workByNumber.get(String(entry.work)))}">${esc(entry.title)}</a>`}
            </div>${entry.description ? `<div class="td-checklist-note"><p>${linkedWorkspaceText(entry.description)}</p></div>` : ''}</div></li>`).join('')}
          </ul>
        </section>` : ''}
        ${!item.boardOnly && nested.length ? `<section class="td-section"><div class="td-section-head"><h3>${icon('columns-3',18)}การ์ดและงานย่อย</h3></div>
          <div class="td-subtasks">${nested.map(child=>`<div class="td-subtask-row"><a data-act="open" href="${openWork(child)}"><span>${esc(child.title)}</span>${statusPill(child.status)}</a></div>`).join('')}</div>
        </section>` : ''}
        ${discussion}
        ${!description && !rows.length && !nested.length && !discussion && !details?.files.length ? '<p class="td-empty-mini">ยังไม่มีรายละเอียดเพิ่มเติม</p>' : ''}`,
      })}</div>
    </dialog>`;
  }

  const selected = card ?? detail;
  const title = selected?.title ?? board?.title ?? project.title;
  return {title,html:(board ? boardSection(board) : projectSection())+(selected ? taskDetails(selected) : '')};
}
