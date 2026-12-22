const mongoose=require('mongoose');
const schema=new mongoose.Schema({
 turnaroundId:{type:mongoose.Schema.Types.ObjectId,ref:'Turnaround',required:true,index:true},
 day:{type:String,required:true,match:/^\d{4}-\d{2}-\d{2}$/},
 code:{type:String,required:true,trim:true,uppercase:true},
 severity:{type:String,enum:['HIGH','MEDIUM','INFO'],required:true},
 title:{type:String,required:true,maxlength:120},
 message:{type:String,required:true,maxlength:500},
 flightLabel:{type:String,maxlength:80},
 active:{type:Boolean,default:true,index:true},
 openedAt:{type:Date,default:Date.now},
 resolvedAt:{type:Date,default:null},
 acknowledgedAt:{type:Date,default:null},
 acknowledgedBy:{type:mongoose.Schema.Types.ObjectId,ref:'User',default:null},
 acknowledgedByName:{type:String,default:''}
},{timestamps:true});
schema.index({turnaroundId:1,day:1,code:1},{unique:true});
schema.index({day:1,active:1,severity:1});
module.exports=mongoose.model('OpsAlert',schema);
