import { LuActivity, LuArrowLeft, LuCalendarRange, LuChartNoAxesColumnIncreasing, LuChevronRight, LuCircleCheck,
  LuClipboardList, LuClock3, LuFileText, LuFolder, LuHistory, LuLayers, LuRefreshCw, LuUsersRound } from 'react-icons/lu';

const icons = {
  activity:LuActivity, back:LuArrowLeft, calendar:LuCalendarRange, chart:LuChartNoAxesColumnIncreasing,
  next:LuChevronRight, done:LuCircleCheck, assignments:LuClipboardList, clock:LuClock3, task:LuFileText,
  project:LuFolder, history:LuHistory, layers:LuLayers, refresh:LuRefreshCw, people:LuUsersRound,
};

export type TeamReportIcon = keyof typeof icons;

export default function TeamReportIcons() {
  return <svg aria-hidden="true" focusable="false" width="0" height="0" className="team-report-icon-library">
    <defs>{Object.entries(icons).map(([name,Icon])=><symbol id={`team-report-icon-${name}`} viewBox="0 0 24 24" key={name}>
      <Icon size={24} />
    </symbol>)}</defs>
  </svg>;
}
