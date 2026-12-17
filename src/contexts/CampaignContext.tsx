import { createContext, useContext, useState, useEffect, useMemo, ReactNode } from 'react';
import { ProcessedCampaignData, Filters, CampaignSummary, CampaignMetrics } from '../types/campaign';
import { fetchCampaignData, fetchSearchTerms } from '../services/api';
import { AGENCY_NAME } from '../config/agency';
import { subDays, isAfter, startOfDay } from 'date-fns';

interface CampaignContextType {
  data: ProcessedCampaignData[];
  filteredData: ProcessedCampaignData[];
  /**
   * Termos de busca do Google Search com os filtros aplicados. Ficam fora de
   * `data` porque a entrega do Google Search já está lá, em linhas de total.
   */
  filteredSearchTerms: ProcessedCampaignData[];
  filters: Filters;
  setFilters: (filters: Filters) => void;
  loading: boolean;
  error: string | null;
  campaigns: CampaignSummary[];
  overallMetrics: CampaignMetrics;
  agencia: string;
  availableFilters: {
    veiculos: string[];
    tiposDeCompra: string[];
    campanhas: string[];
    numerosPi: string[];
    clientes: string[];
  };
}

const CampaignContext = createContext<CampaignContextType | undefined>(undefined);

export const useCampaign = () => {
  const context = useContext(CampaignContext);
  if (!context) {
    throw new Error('useCampaign deve ser usado dentro de um CampaignProvider');
  }
  return context;
};

interface CampaignProviderProps {
  children: ReactNode;
}

/** Limpeza comum a todas as fontes antes de entrar no dashboard. */
const prepareRows = (rows: ProcessedCampaignData[]): ProcessedCampaignData[] => {
  // Corte D-1: o dia corrente ainda está com entrega parcial, então só
  // entram dados até ontem. Feito aqui uma vez para valer em todos os
  // níveis (agência, cliente, campanha, PI) e em todos os componentes.
  const today = startOfDay(new Date());

  return rows
    // Remove linhas sem campanha definida
    .filter(item => item.campanha && item.campanha.trim() !== '' && item.date < today)
    // Normaliza números de PI removendo zeros à esquerda
    .map(item => ({
      ...item,
      numeroPi: item.numeroPi ? item.numeroPi.replace(/^0+/, '') || '0' : item.numeroPi
    }));
};

const applyFilters = (rows: ProcessedCampaignData[], filters: Filters): ProcessedCampaignData[] => {
  let filtered = [...rows];

  if (filters.dateRange.start) {
    filtered = filtered.filter(d => d.date >= filters.dateRange.start!);
  }
  if (filters.dateRange.end) {
    filtered = filtered.filter(d => d.date <= filters.dateRange.end!);
  }
  if (filters.campanha.length > 0) {
    filtered = filtered.filter(d => filters.campanha.includes(d.campanha));
  }
  if (filters.numeroPi) {
    filtered = filtered.filter(d => d.numeroPi === filters.numeroPi);
  }
  if (filters.veiculo.length > 0) {
    filtered = filtered.filter(d => filters.veiculo.includes(d.veiculo));
  }
  if (filters.tipoDeCompra.length > 0) {
    filtered = filtered.filter(d => filters.tipoDeCompra.includes(d.tipoDeCompra));
  }

  return filtered;
};

export const CampaignProvider = ({ children }: CampaignProviderProps) => {
  const [data, setData] = useState<ProcessedCampaignData[]>([]);
  const [filteredData, setFilteredData] = useState<ProcessedCampaignData[]>([]);
  const [searchTerms, setSearchTerms] = useState<ProcessedCampaignData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>({
    dateRange: { start: null, end: null },
    veiculo: [],
    tipoDeCompra: [],
    campanha: [],
    numeroPi: null
  });

  useEffect(() => {
    const loadData = async () => {
      try {
        setLoading(true);

        const campaignData = prepareRows(await fetchCampaignData());

        setData(campaignData);
        setFilteredData(campaignData);
        setError(null);
      } catch (err) {
        setError('Erro ao carregar dados das campanhas');
        console.error(err);
      } finally {
        setLoading(false);
      }
    };

    loadData();

    // Carrega à parte: é a fonte mais pesada e só alimenta um card, então não
    // segura a abertura do dashboard. O card aparece quando ela chega.
    fetchSearchTerms()
      .then(rows => setSearchTerms(prepareRows(rows)))
      .catch(err => console.error('Erro ao carregar termos de busca:', err));
  }, []);

  useEffect(() => {
    setFilteredData(applyFilters(data, filters));
  }, [filters, data]);

  const filteredSearchTerms = useMemo(
    () => applyFilters(searchTerms, filters),
    [searchTerms, filters]
  );

  const calculateMetrics = (dataSet: ProcessedCampaignData[]): CampaignMetrics => {
    const totals = dataSet.reduce(
      (acc, row) => ({
        investimento: acc.investimento + row.cost,
        investimentoReal: acc.investimentoReal + row.cost,
        impressoes: acc.impressoes + row.impressions,
        cliques: acc.cliques + row.clicks,
        views: acc.views + row.videoViews,
        engajamento: acc.engajamento + row.totalEngagements
      }),
      { investimento: 0, investimentoReal: 0, impressoes: 0, cliques: 0, views: 0, engajamento: 0 }
    );
   
    const result = {
      ...totals,
      cpm: totals.impressoes > 0 ? (totals.investimento / totals.impressoes) * 1000 : 0,
      cpc: totals.cliques > 0 ? totals.investimento / totals.cliques : 0,
      cpv: totals.views > 0 ? totals.investimento / totals.views : 0,
      cpe: totals.engajamento > 0 ? totals.investimento / totals.engajamento : 0,
      ctr: totals.impressoes > 0 ? (totals.cliques / totals.impressoes) * 100 : 0,
      vtr: totals.impressoes > 0 ? (dataSet.reduce((acc, row) => acc + row.videoCompletions, 0) / totals.impressoes) * 100 : 0,
      taxaEngajamento: totals.impressoes > 0 ? (totals.engajamento / totals.impressoes) * 100 : 0
    };
    return result;
  };

  const campaigns: CampaignSummary[] = Array.from(
    new Set(filteredData.map(d => d.campanha))
  )
    .filter(Boolean)
    .map(campanhaNome => {
      const campanhaData = filteredData.filter(d => d.campanha === campanhaNome);

      // Para a bolinha de status, usa a data atual (não a data máxima dos dados)
      // Isso garante que mostra verde se há dados nos últimos 7 dias reais
      const sevenDaysAgoFromToday = subDays(new Date(), 7);
      const recentData = campanhaData.filter(d => isAfter(d.date, sevenDaysAgoFromToday));

      const isActive = recentData.some(
        d => (d.impressions > 0 || d.clicks > 0 || d.videoViews > 0 || d.videoCompletions > 0 || d.totalEngagements > 0) && d.cost > 0
      );

      const lastActivity = campanhaData.reduce(
        (latest, d) => (d.date > latest ? d.date : latest),
        new Date(0)
      );

      return {
        nome: campanhaNome,
        status: (isActive ? 'active' : 'inactive') as 'active' | 'inactive',
        lastActivity,
        metrics: calculateMetrics(campanhaData)
      };
    })
    .sort((a, b) => b.lastActivity.getTime() - a.lastActivity.getTime());

  const overallMetrics = calculateMetrics(filteredData);

  const availableFilters = {
    veiculos: Array.from(new Set(data.map(d => d.veiculo).filter(Boolean))),
    tiposDeCompra: Array.from(new Set(data.map(d => d.tipoDeCompra).filter(Boolean))),
    campanhas: Array.from(new Set(data.map(d => d.campanha).filter(Boolean))),
    numerosPi: Array.from(new Set(data.map(d => d.numeroPi).filter(Boolean))),
    clientes: Array.from(new Set(data.map(d => d.cliente).filter(Boolean)))
  };

  // Nome da agência: vem da planilha quando existir a coluna, senão da config.
  const agencia = data.find(d => d.agencia && d.agencia.trim() !== '')?.agencia ?? AGENCY_NAME;

  return (
    <CampaignContext.Provider
      value={{
        data,
        filteredData,
        filteredSearchTerms,
        filters,
        setFilters,
        loading,
        error,
        campaigns,
        overallMetrics,
        agencia,
        availableFilters
      }}
    >
      {children}
    </CampaignContext.Provider>
  );
};
