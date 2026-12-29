from decimal import Decimal
import unittest
from quarterly_marks import evaluate, score, select


class QuarterlyTest(unittest.TestCase):
    def test_lost_security_and_split_flag_stay_in_denominator(self):
        ids = list('ABC')
        opening = dict.fromkeys(ids, Decimal(10))
        result = score(ids,opening,dict(A=Decimal(11),C=Decimal(4)))
        self.assertEqual((result['wins'],result['missing'],result['extreme']),(1,1,1))
        self.assertEqual((result['lower'],result['upper']),(1/3,1))

    def test_as_of_selection_and_late_reports(self):
        old = dict.fromkeys(range(30),Decimal(100))
        new = {k: Decimal(k+100) for k in old}
        self.assertEqual(select(old,new)[1],[27,28,29])
        sources = [dict(period=d,accepted=t,accession=d) for d,t in [
            ('2025-03-31','2025-05-01'),('2025-06-30','2025-10-01'),
            ('2025-09-30','2025-11-01'),('2025-12-31','2026-02-01')]]
        with self.assertRaisesRegex(ValueError,'lookahead'):
            evaluate(sources,[old,new,old,new])
        sources[1]['accepted'] = '2025-09-01'
        out = evaluate(sources,[old,new,old,{k:v for k,v in new.items() if k < 27}])
        self.assertEqual(out['periods'][0]['selected']['missing'],3)
