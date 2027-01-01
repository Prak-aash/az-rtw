import { useState, useEffect, useMemo } from 'react';
import {
  format,
  parse,
  setMonth,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  isWeekend,
  isSameMonth,
  addDays,
  subDays,
  differenceInCalendarDays,
  startOfDay,
} from 'date-fns';
import { BarChart, TrendingUp, Download, Calendar, Sparkles } from 'lucide-react';
import { attendanceDB } from './Data';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

// Easily change how many leave days a single suggestion can use
const MAX_LEAVE_DAYS = 2;

interface MonthlyData {
  month: string;
  attendancePercentage: number;
  workingDays: string[];
  holidays: string[];
}

interface FixedHolidayItem {
  date: string;
  occasion: string;
  type?: 'fixed' | 'optional';
}

interface TargetImpact {
  monthLabel: string;
  before: number;
  after: number;
}

interface LeaveSuggestion {
  id: string;
  start: Date;
  end: Date;
  totalDays: number;
  leaveDates: Date[];
  occasions: string[];
  impacts: TargetImpact[];
}

const parseLocalDate = (dateStr: string) => parse(dateStr, 'yyyy-MM-dd', new Date());

export function YearlyReport() {
  const [yearlyData, setYearlyData] = useState<MonthlyData[]>([]);
  const [selectedYear, setSelectedYear] = useState(Math.max(2027, new Date().getFullYear()));
  const [loading, setLoading] = useState(true);
  const [fixedHolidays, setFixedHolidays] = useState<FixedHolidayItem[]>([]);
  const [activeTab, setActiveTab] = useState<'report' | 'suggestions'>('report');

  const loadYearlyData = async () => {
    setLoading(true);
    try {
      const records = await attendanceDB.getAllRecords();
      const yearRecords = records.filter(record => {
        const recordYear = parse(record.month, 'yyyy-MM', new Date()).getFullYear();
        return recordYear === selectedYear;
      });

      const fixedHolidayDates = fixedHolidays.map(item => item.date);
      const fixedSet = new Set(fixedHolidayDates);

      const allMonths = Array.from({ length: 12 }, (_, index) => {
        const date = setMonth(new Date(selectedYear, 0), index);
        const monthKey = format(date, 'yyyy-MM');
        const existingRecord = yearRecords.find(record => record.month === monthKey);
        const userWorkingDays = (existingRecord?.workingDays || []).filter(
          dateStr => !fixedSet.has(dateStr)
        );
        const userHolidays = existingRecord?.holidays || [];
        const monthFixedHolidays = fixedHolidayDates.filter(dateStr =>
          dateStr.startsWith(monthKey)
        );
        const combinedHolidays = Array.from(new Set([...userHolidays, ...monthFixedHolidays]));

        const monthDays = eachDayOfInterval({
          start: startOfMonth(date),
          end: endOfMonth(date),
        });
        const totalWorkingDays = monthDays.filter(d => !isWeekend(d)).length;
        const holidayCount = combinedHolidays.filter(dateStr => {
          const d = new Date(dateStr);
          return !isWeekend(d) && isSameMonth(d, date);
        }).length;
        const netWorkingDays = totalWorkingDays - holidayCount;
        const requiredWorkingDays = Math.floor(netWorkingDays * 0.6);
        const currentAttendance = userWorkingDays.filter(dateStr => {
          const d = new Date(dateStr);
          return !isWeekend(d) && isSameMonth(d, date);
        }).length;
        const attendancePercentage =
          netWorkingDays > 0 && currentAttendance > 0
            ? Number(
                Math.max(
                  0,
                  60 + ((currentAttendance - requiredWorkingDays) / netWorkingDays) * 100
                ).toFixed(2)
              )
            : 0;

        return {
          month: monthKey,
          attendancePercentage,
          workingDays: userWorkingDays,
          holidays: combinedHolidays,
        };
      });

      setYearlyData(allMonths);
    } catch (error) {
      console.error('Error loading yearly data:', error);
    }
    setLoading(false);
  };

  useEffect(() => {
    const loadFixedHolidays = async () => {
      try {
        const res = await fetch('/holidays.json');
        if (!res.ok) return;
        const data: FixedHolidayItem[] = await res.json();
        setFixedHolidays(data.filter(item => item?.date && item.type !== 'optional'));
      } catch (error) {
        console.error('Error loading fixed holidays:', error);
      }
    };

    loadFixedHolidays();
  }, []);

  useEffect(() => {
    loadYearlyData();
  }, [selectedYear, fixedHolidays]);

  useEffect(() => {
    const handleDataUpdate = () => {
      loadYearlyData();
    };

    window.addEventListener('attendance-updated', handleDataUpdate);
    return () => {
      window.removeEventListener('attendance-updated', handleDataUpdate);
    };
  }, [selectedYear, fixedHolidays]);

  const leaveSuggestions = useMemo<LeaveSuggestion[]>(() => {
    if (fixedHolidays.length === 0) return [];

    const holidayMap = new Map<string, string>();
    fixedHolidays.forEach(item => {
      holidayMap.set(item.date, item.occasion || 'Fixed Holiday');
    });

    const isOff = (d: Date) => isWeekend(d) || holidayMap.has(format(d, 'yyyy-MM-dd'));

    const expandOffBlock = (start: Date, end: Date): [Date, Date] => {
      let s = start;
      while (isOff(subDays(s, 1))) {
        s = subDays(s, 1);
      }
      let e = end;
      while (isOff(addDays(e, 1))) {
        e = addDays(e, 1);
      }
      return [s, e];
    };

    const computeImpacts = (leaveDates: Date[]): TargetImpact[] => {
      if (leaveDates.length === 0) return [];

      const byMonth = new Map<string, string[]>();
      leaveDates.forEach(d => {
        const mk = format(d, 'yyyy-MM');
        const ds = format(d, 'yyyy-MM-dd');
        const list = byMonth.get(mk) || [];
        list.push(ds);
        byMonth.set(mk, list);
      });

      const impacts: TargetImpact[] = [];
      byMonth.forEach((datesInMonth, monthKey) => {
        const monthDate = parse(monthKey, 'yyyy-MM', new Date());
        const monthDays = eachDayOfInterval({
          start: startOfMonth(monthDate),
          end: endOfMonth(monthDate),
        });
        const totalWorkingDays = monthDays.filter(d => !isWeekend(d)).length;
        const monthRecord = yearlyData.find(m => m.month === monthKey);
        const existingHolidays = new Set(monthRecord?.holidays || []);
        const currentHolidayCount = Array.from(existingHolidays).filter(dateStr => {
          const d = parseLocalDate(dateStr);
          return !isWeekend(d) && isSameMonth(d, monthDate);
        }).length;

        const additionalLeaves = datesInMonth.filter(ds => !existingHolidays.has(ds)).length;
        const before = Math.floor((totalWorkingDays - currentHolidayCount) * 0.6);
        const after = Math.floor(
          (totalWorkingDays - currentHolidayCount - additionalLeaves) * 0.6
        );

        impacts.push({
          monthLabel: format(monthDate, 'MMM'),
          before,
          after,
        });
      });

      return impacts;
    };

    const collectOccasions = (start: Date, end: Date): string[] => {
      const seen = new Set<string>();
      eachDayOfInterval({ start, end }).forEach(d => {
        const occ = holidayMap.get(format(d, 'yyyy-MM-dd'));
        if (occ) seen.add(occ);
      });
      return Array.from(seen);
    };

    const today = startOfDay(new Date());
    const yearDays = eachDayOfInterval({
      start: new Date(selectedYear, 0, 1),
      end: new Date(selectedYear, 11, 31),
    });

    const seenKeys = new Set<string>();
    const results: LeaveSuggestion[] = [];

    // 1. Natural 0-leave long weekends (fixed holiday touching a weekend -> 3+ days)
    fixedHolidays.forEach(item => {
      const hd = parseLocalDate(item.date);
      if (hd.getFullYear() !== selectedYear) return;
      const [s, e] = expandOffBlock(hd, hd);
      const totalDays = differenceInCalendarDays(e, s) + 1;
      if (totalDays >= 3 && e >= today) {
        const key = `${format(s, 'yyyy-MM-dd')}|${format(e, 'yyyy-MM-dd')}|`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          results.push({
            id: key,
            start: s,
            end: e,
            totalDays,
            leaveDates: [],
            occasions: collectOccasions(s, e),
            impacts: [],
          });
        }
      }
    });

    // 2. True bridge suggestions: 1..MAX_LEAVE_DAYS workdays strictly between two off blocks
    for (let i = 0; i < yearDays.length; i++) {
      const startDay = yearDays[i];
      if (isOff(startDay)) continue;
      if (!isOff(subDays(startDay, 1))) continue;

      const leaveDates: Date[] = [];
      for (let k = 0; k < MAX_LEAVE_DAYS; k++) {
        if (i + k >= yearDays.length) break;
        const cur = yearDays[i + k];
        if (isOff(cur)) break;
        leaveDates.push(cur);
      }

      if (leaveDates.length === 0) continue;
      const lastLeave = leaveDates[leaveDates.length - 1];
      if (!isOff(addDays(lastLeave, 1))) continue;
      if (leaveDates[0] < today) continue;

      const [s, e] = expandOffBlock(leaveDates[0], lastLeave);
      const occasions = collectOccasions(s, e);
      if (occasions.length === 0) continue;

      const totalDays = differenceInCalendarDays(e, s) + 1;
      const leaveKey = leaveDates.map(d => format(d, 'yyyy-MM-dd')).join(',');
      const key = `${format(s, 'yyyy-MM-dd')}|${format(e, 'yyyy-MM-dd')}|${leaveKey}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        results.push({
          id: key,
          start: s,
          end: e,
          totalDays,
          leaveDates,
          occasions,
          impacts: computeImpacts(leaveDates),
        });
      }
    }

    return results.sort((a, b) => {
      const startDiff = a.start.getTime() - b.start.getTime();
      if (startDiff !== 0) return startDiff;
      const leaveDiff = a.leaveDates.length - b.leaveDates.length;
      if (leaveDiff !== 0) return leaveDiff;
      return a.end.getTime() - b.end.getTime();
    });
  }, [fixedHolidays, selectedYear, yearlyData]);

  const averageAttendance = Math.round(
    yearlyData.reduce((sum, month) => sum + month.attendancePercentage, 0) / 12
  );

  const monthsAboveTarget = yearlyData.filter(month => month.attendancePercentage >= 60).length;

  const getMonthStatus = (month: MonthlyData) => {
    if (month.workingDays.length === 0) {
      return <span className="text-gray-400">-</span>;
    }
    return month.attendancePercentage >= 60 ? (
      <span className="text-green-600">Met</span>
    ) : (
      <span className="text-red-600">Not Met</span>
    );
  };

  const downloadReport = () => {
    const doc = new jsPDF();

    // Add title
    doc.setFontSize(16);
    doc.text(`Attendance Report - ${selectedYear}`, 14, 20);

    // Add generation date
    doc.setFontSize(10);
    doc.text(`Generated on: ${format(new Date(), 'PPP')}`, 14, 30);

    // Add summary
    doc.setFontSize(12);
    doc.text('Summary:', 14, 40);
    doc.setFontSize(10);
    doc.text(`Average Attendance: ${averageAttendance}%`, 20, 48);
    doc.text(`Target Achievement: ${monthsAboveTarget} out of 12 months`, 20, 56);

    // Add monthly data table
    const tableData = yearlyData.map(month => [
      format(parse(month.month, 'yyyy-MM', new Date()), 'MMMM'),
      month.workingDays.length > 0 ? `${month.attendancePercentage}%` : '-',
      month.workingDays.length || '-',
      month.holidays.length || '-',
      month.workingDays.length > 0
        ? month.attendancePercentage >= 60
          ? 'Met'
          : 'Not Met'
        : '-',
    ]);

    autoTable(doc, {
      startY: 65,
      head: [['Month', 'Attendance', 'Working Days', 'Holidays', 'Target Status']],
      body: tableData,
      theme: 'grid',
      headStyles: {
        fillColor: [79, 70, 229],
        textColor: 255,
        fontSize: 10,
        fontStyle: 'bold',
      },
      styles: {
        fontSize: 9,
        cellPadding: 3,
      },
      alternateRowStyles: {
        fillColor: [245, 247, 250],
      },
    });

    doc.save(`attendance-report-${selectedYear}.pdf`);
  };

  const formatDateRange = (start: Date, end: Date) => {
    if (isSameMonth(start, end)) {
      return `${format(start, 'MMM d')}–${format(end, 'd')}`;
    }
    return `${format(start, 'MMM d')}–${format(end, 'MMM d')}`;
  };

  const currentYear = new Date().getFullYear();
  const years = Array.from(
    { length: Math.max(1, currentYear - 2027 + 1) },
    (_, index) => 2027 + index
  );

  return (
    <div className="bg-white rounded-xl shadow-sm p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-lg">
          <button
            onClick={() => setActiveTab('report')}
            className={`px-3 py-1.5 rounded-md text-sm font-medium flex items-center gap-2 transition-colors duration-200 ${
              activeTab === 'report'
                ? 'bg-white text-indigo-600 shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <BarChart className="w-4 h-4" />
            Yearly Report
          </button>
          <button
            onClick={() => setActiveTab('suggestions')}
            className={`px-3 py-1.5 rounded-md text-sm font-medium flex items-center gap-2 transition-colors duration-200 ${
              activeTab === 'suggestions'
                ? 'bg-white text-indigo-600 shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            Leave Suggestions
          </button>
        </div>
        <select
          value={selectedYear}
          onChange={e => setSelectedYear(Number(e.target.value))}
          className="px-3 py-2 border rounded-md text-sm"
        >
          {years.map(year => (
            <option key={year} value={year}>
              {year}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className="text-center py-8 text-gray-500">Loading...</div>
      ) : activeTab === 'report' ? (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
            <div className="bg-indigo-100 p-4 rounded-lg">
              <div className="flex items-center gap-3 mb-2">
                <TrendingUp className="w-5 h-5 text-indigo-600" />
                <h3 className="font-medium text-gray-900">Average Attendance</h3>
              </div>
              <p className="text-2xl font-bold text-indigo-600">{averageAttendance}%</p>
            </div>
            <div className="bg-green-100 p-4 rounded-lg">
              <div className="flex items-center gap-3 mb-2">
                <Calendar className="w-5 h-5 text-green-600" />
                <h3 className="font-medium text-gray-900">Target Achievement</h3>
              </div>
              <p className="text-2xl font-bold text-green-600">
                {monthsAboveTarget} / 12
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b">
                  <th className="py-3 text-left">Month</th>
                  <th className="py-3 text-right">Attendance</th>
                  <th className="py-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody>
                {yearlyData.map(month => (
                  <tr
                    key={month.month}
                    className="border-b transition-all duration-200 hover:bg-gray-50 cursor-default group"
                  >
                    <td className="py-3 group-hover:pl-2 transition-all duration-200">
                      {format(parse(month.month, 'yyyy-MM', new Date()), 'MMMM')}
                    </td>
                    <td className="py-3 text-right font-medium group-hover:scale-105 transition-all duration-200 origin-right">
                      {month.workingDays.length > 0 ? `${month.attendancePercentage}%` : '-'}
                    </td>
                    <td className="py-3 text-right group-hover:font-medium transition-all duration-200">
                      {getMonthStatus(month)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-6 flex justify-end">
            <button
              onClick={downloadReport}
              className="px-4 py-2 bg-indigo-600 text-white rounded-md hover:bg-indigo-700 flex items-center gap-2 transition-colors duration-200"
            >
              <Download className="w-4 h-4" />
              Download Report
            </button>
          </div>
        </>
      ) : leaveSuggestions.length === 0 ? (
        <div className="text-center py-8 text-gray-500">
          No upcoming leave suggestions for {selectedYear}.
        </div>
      ) : (
        <div className="space-y-3">
          {leaveSuggestions.map(suggestion => {
            const leaveCount = suggestion.leaveDates.length;
            const isFreeWeekend = leaveCount === 0;
            const badgeStyle = isFreeWeekend
              ? 'bg-gray-100 text-gray-700 border-gray-200'
              : leaveCount === 1
                ? 'bg-green-100 text-green-800 border-green-200'
                : 'bg-indigo-100 text-indigo-800 border-indigo-200';
            const actionLabel = isFreeWeekend
              ? 'No leave needed'
              : leaveCount === 1
                ? `Take ${format(suggestion.leaveDates[0], 'EEE, MMM d')}`
                : `Take ${format(suggestion.leaveDates[0], 'EEE')}–${format(
                    suggestion.leaveDates[leaveCount - 1],
                    'EEE'
                  )} (${formatDateRange(
                    suggestion.leaveDates[0],
                    suggestion.leaveDates[leaveCount - 1]
                  )})`;

            return (
              <div
                key={suggestion.id}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors duration-200"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className={`w-14 h-14 rounded-lg border flex flex-col items-center justify-center shrink-0 tabular-nums ${badgeStyle}`}
                  >
                    <span className="text-lg font-bold leading-none">
                      {suggestion.totalDays}
                    </span>
                    <span className="text-[11px] leading-tight mt-0.5">
                      {suggestion.totalDays === 1 ? 'day' : 'days'}
                    </span>
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold text-gray-900">{actionLabel}</p>
                      {!isFreeWeekend && (
                        <span
                          className={`text-xs font-semibold px-2 py-0.5 rounded-full border ${badgeStyle}`}
                        >
                          {leaveCount} {leaveCount === 1 ? 'leave' : 'leaves'}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-gray-600">
                      {formatDateRange(suggestion.start, suggestion.end)} ·{' '}
                      {suggestion.occasions.join(' + ')}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  {isFreeWeekend ? (
                    <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-green-50 text-green-700 border border-green-200">
                      No target change
                    </span>
                  ) : (
                    suggestion.impacts.map(impact => (
                      <span
                        key={impact.monthLabel}
                        className={`text-xs font-medium px-2.5 py-1 rounded-md border ${
                          impact.after < impact.before
                            ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            : 'bg-gray-50 text-gray-600 border-gray-200'
                        }`}
                      >
                        {impact.monthLabel} Exp.OA: {impact.before} → {impact.after}
                      </span>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
