#include "PocketSynth/tone.h"
#include <cstdio>
int main(){
  Waves w;
  w.init();
  double worst=0;
  for(int n=0;n<=24;n++) for(int v=0;v<3;v++){
    uint32_t p=0,delta=increment(n);
    int prev=0,first=0,end=0,count=0;
    for(unsigned i=0;i<4*rate;i++,p+=delta){
      int x=w.sample(v,p);
      if(prev<0 && x>=0){
        if(!first) first=i;
        else count++;
        end=i;
      }
      prev=x;
    }
    if(count<1) return 1;
    double f=double(rate)*count/(end-first);
    double cents=1200*log2(f/(440*pow(2.,(n+48-69)/12.)));
    if(n==21) printf("A4 voice %d: %.5f Hz\n",v,f);
    worst=fmax(worst,fabs(cents));
  }
  printf("75 cases, max error %.4f cents\n",worst);
  return worst>0.05;
}
