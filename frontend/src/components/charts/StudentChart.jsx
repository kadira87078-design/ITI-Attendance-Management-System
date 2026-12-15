import { Pie, PieChart, Cell, ResponsiveContainer, Tooltip } from 'recharts';

export const StudentChart = ({ present, absent, late, leave }) => {
  const lateOrLeave = late ?? leave;
  const data = [
    { name: 'Present', value: present, color: '#169b62' },
    { name: 'Absent', value: absent, color: '#d94b55' },
    { name: late != null ? 'Late' : 'Leave', value: lateOrLeave, color: '#e8912d' }
  ].filter((d) => d.value > 0);

  if (!data.length) {
    return <div className="empty-state">No attendance data for this period.</div>;
  }

  return (
    <ResponsiveContainer width="100%" height={210}>
      <PieChart>
        <Pie data={data} dataKey="value" nameKey="name" innerRadius={58} outerRadius={82} paddingAngle={2}>
          {data.map((d) => (
            <Cell key={d.name} fill={d.color} />
          ))}
        </Pie>
        <Tooltip />
      </PieChart>
    </ResponsiveContainer>
  );
};
