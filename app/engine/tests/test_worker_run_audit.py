import pytest
from integra_runtime import worker_run, workers
ITEM={'task':'read','scope':[],'output':'draft'}
USAGE={'input_tokens':11,'output_tokens':5,'usd':0.1}

def test_late_result_cannot_integrate_after_deadline():
    registry=workers.Registry(); moments=[0]
    def adapter(item,stop):
        moments[0]=101
        return {'output':'late','revision':'new','usage':USAGE}
    result=worker_run.run(registry,[ITEM],owner='audit',adapter=adapter,deadline=100,clock=lambda:moments[0])
    assert result['ran'][0]['state']=='failed'
    assert result['stopped']=='deadline'
    assert registry.get('w1')['integrated'] is False
    assert result['usage']==USAGE

@pytest.mark.parametrize('answer',[None,42,{'output':{'wrong':'type'}}])
def test_malformed_adapter_result_fails(answer):
    registry=workers.Registry()
    result=worker_run.run(registry,[ITEM],owner='audit',adapter=lambda *args:answer)
    assert result['ran'][0]['state']=='failed'


def test_adapter_error_does_not_erase_usage_receipt():
    def adapter(*args):
        error=ValueError('cut off');error.usage=USAGE;raise error
    registry=workers.Registry()
    result=worker_run.run(registry,[ITEM],owner='audit',adapter=adapter)
    assert result['usage']==USAGE
    assert registry.get('w1')['usage']==USAGE


def test_backend_object_implements_supported_run_contract():
    class Adapter:
        def run(self,item,stop):return {'output':'ok','usage':USAGE}
    result=worker_run.run(workers.Registry(),[ITEM],owner='audit',adapter=Adapter())
    assert result['ran'][0]['state']=='done'


def test_cancelled_batch_keeps_paid_receipt_without_reviving_output():
    registry=workers.Registry()
    def adapter(item, stop):
        registry.cancel('w1',owner='audit')
        return {'output':'late','usage':USAGE}
    result=worker_run.run(registry,[ITEM],owner='audit',adapter=adapter)
    assert registry.get('w1')['status']=='cancelled'
    assert registry.get('w1')['integrated'] is False
    assert result['usage']==USAGE
    assert registry.summary()['usage']==USAGE


def test_cancelled_driver_keeps_paid_receipt_without_reviving_output():
    from integra_runtime.worker_adapter import run
    registry=workers.Registry()
    class Adapter:
        def run(self,item,stop):
            registry.cancel('w1',owner='audit')
            return {'output':'late','usage':USAGE}
    result=run(registry,Adapter(),ITEM,owner='audit')
    assert result['status']=='cancelled'
    assert registry.get('w1')['status']=='cancelled'
    assert registry.summary()['usage']==USAGE


def test_cancelled_error_retains_receipt_and_receipt_cannot_be_replaced():
    registry=workers.Registry()
    def adapter(item,stop):
        registry.cancel('w1',owner='audit')
        error=ValueError('cut off');error.usage=USAGE;raise error
    result=worker_run.run(registry,[ITEM],owner='audit',adapter=adapter)
    assert result['ran'][0]['state']=='cancelled'
    assert result['usage']==USAGE
    assert registry._record_cancelled_usage('w1','other',{'usd':99})=={}
    assert registry._record_cancelled_usage('w1','audit',{'usd':99})=={}
    assert registry.summary()['usage']==USAGE
