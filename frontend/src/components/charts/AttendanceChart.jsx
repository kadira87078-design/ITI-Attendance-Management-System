import {
  Bar,
  BarChart,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  CartesianGrid
} from 'recharts';
import { useNavigate } from 'react-router-dom';

export const AttendanceChart = ({ data, type = 'bars', fill = false }) => {
  const navigate = useNavigate();

  if (type === 'bars') {
    return (
      <ResponsiveContainer width="100%" height={fill ? '100%' : 280}>
        <BarChart data={data} margin={{ top: 8, right: 10, left: -12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e6ebf2" />
          <XAxis dataKey="code" tick={{ fontSize: 11, fill: '#718096' }} axisLine={false} tickLine={false} />
          <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#718096' }} axisLine={false} tickLine={false} />
          <Tooltip formatter={(v) => `${v}%`} />
          <Bar
            dataKey="percent"
            radius={[6, 6, 0, 0]}
            cursor="pointer"
            onClick={(_, index) => {
              const row = data[index];
              if (row?.code) navigate(`/trades/${row.code}`);
            }}
          >
            {data.map((d) => (
              <Cell key={d.code} fill={d.level === 'SR' ? '#2864dc' : '#7aa5ef'} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    );
  }

  const lineData = data.map((d) => ({ ...d, value: d.holiday ? null : d.percent }));
  return (
    <ResponsiveContainer width="100%" height={fill ? '100%' : 240}>
      <LineChart data={lineData} margin={{ top: 8, right: 12, left: -14, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e6ebf2" />
        <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#718096' }} axisLine={false} tickLine={false} />
        <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#718096' }} axisLine={false} tickLine={false} />
        <Tooltip formatter={(v) => (v == null ? 'Holiday' : `${v}%`)} labelFormatter={(l) => `Day ${l}`} />
        <Line type="monotone" dataKey="value" stroke="#2864dc" strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} />
      </LineChart>
    </ResponsiveContainer>
  );
};
